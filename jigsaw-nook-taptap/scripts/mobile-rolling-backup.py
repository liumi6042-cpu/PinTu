"""Daily compressed rolling SQLite online backup for jigsaw-mobile-v3.

Uses read-only `VACUUM INTO` + `PRAGMA quick_check` + lossless gzip compression,
verifies free disk headroom upfront, removes incomplete artifacts on failure,
and prunes older rolling snapshots only after the new snapshot is verified.
"""
import argparse
import gzip
import hashlib
import json
import os
import pathlib
import re
import shutil
import sqlite3
import time
from contextlib import closing, contextmanager

DEFAULT_SHARED = pathlib.Path('/srv/sites/jigsaw-mobile-v3/shared')
DEFAULT_MIN_FREE_MIB = 1536
PREFIX_PATTERN = r'[a-z0-9][a-z0-9_-]{0,24}'


def ensure(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


@contextmanager
def backup_lock(folder):
    try:
        import fcntl
    except ImportError:
        yield
        return
    descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(descriptor)


def compress_and_verify_gzip(source, destination):
    raw_hash = hashlib.sha256()
    raw_size = 0
    with source.open('rb') as inp, gzip.open(destination, 'wb', compresslevel=6) as out:
        for chunk in iter(lambda: inp.read(1024 * 1024), b''):
            raw_hash.update(chunk)
            raw_size += len(chunk)
            out.write(chunk)
    verify_hash = hashlib.sha256()
    verify_size = 0
    with gzip.open(destination, 'rb') as check:
        for chunk in iter(lambda: check.read(1024 * 1024), b''):
            verify_hash.update(chunk)
            verify_size += len(chunk)
    ensure(verify_size == raw_size and verify_hash.hexdigest() == raw_hash.hexdigest(), 'Gzip backup verification failed: ' + str(destination))
    destination.chmod(0o600)
    source.unlink()
    return raw_size, raw_hash.hexdigest(), destination.stat().st_size, digest(destination)


def prune_rolling_backups(backup_dir, *, prefix='daily-', keep=3, protect=()):
    if not backup_dir.is_dir():
        return []
    keep_count = max(1, int(keep))
    protected = set(protect)
    candidates = [entry for entry in backup_dir.iterdir() if entry.is_dir() and not entry.is_symlink() and entry.name.startswith(prefix)]
    candidates.sort(key=lambda entry: (entry.stat().st_mtime_ns, entry.name), reverse=True)
    retained = protected | {entry.name for entry in candidates[:keep_count]}
    removed = []
    for entry in candidates:
        if entry.name in retained:
            continue
        shutil.rmtree(entry)
        removed.append(entry.name)
    return removed


def run_rolling_backup(shared, backup_dir=None, *, prefix='daily-', keep=3, min_free_bytes=DEFAULT_MIN_FREE_MIB * 1024 * 1024, timestamp=None):
    shared = pathlib.Path(shared).resolve(strict=True)
    ensure(shared.is_dir(), 'Shared directory missing: ' + str(shared))
    ensure(re.fullmatch(PREFIX_PATTERN, prefix), 'Invalid backup prefix')
    target_root = pathlib.Path(backup_dir).resolve() if backup_dir else (shared / 'backups')
    target_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with backup_lock(target_root):
        databases = sorted(path for path in shared.glob('*') if path.is_file() and path.suffix in ('.sqlite', '.sqlite3', '.db'))
        ensure(shared / 'mobile-v3.sqlite' in databases and shared / 'sessions.sqlite' in databases, 'Expected persistent mobile/session databases missing')
        needed = sum(path.stat().st_size for path in databases) + int(min_free_bytes)
        free = shutil.disk_usage(target_root).free
        ensure(free >= needed, f'Insufficient free disk space for rolling backup: {free} bytes available, need at least {needed} bytes')
        stamp = timestamp or time.strftime('%Y%m%d-%H%M%S', time.gmtime())
        folder_name = f'{prefix}{stamp}'
        folder = target_root / folder_name
        ensure(not folder.exists() and not folder.is_symlink(), 'Backup destination already exists: ' + str(folder))
        folder.mkdir(mode=0o700, parents=False, exist_ok=False)
        records = []
        try:
            for source in databases:
                ensure(not source.is_symlink() and shared in source.resolve().parents, 'Database path escapes shared storage')
                raw_dest = folder / source.name
                with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True, timeout=30)) as original:
                    original.execute('VACUUM INTO ?', (str(raw_dest),))
                with closing(sqlite3.connect(raw_dest.as_uri() + '?mode=ro', uri=True, timeout=30)) as check:
                    ensure(check.execute('PRAGMA quick_check').fetchone() == ('ok',), 'SQLite backup verification failed: ' + source.name)
                gz_dest = folder / (source.name + '.gz')
                raw_size, raw_sha, gz_size, gz_sha = compress_and_verify_gzip(raw_dest, gz_dest)
                records.append({
                    'name': gz_dest.name,
                    'sha256': gz_sha,
                    'bytes': gz_size,
                    'uncompressedBytes': raw_size,
                    'uncompressedSha256': raw_sha,
                    'compressed': 'gzip',
                })
            manifest = {
                'createdAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                'folder': folder_name,
                'strategy': 'sqlite-vacuum-into-gzip',
                'databases': records,
            }
            manifest_path = folder / 'backup.json'
            manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
            manifest_path.chmod(0o600)
        except Exception:
            shutil.rmtree(folder, ignore_errors=True)
            raise
        pruned = prune_rolling_backups(target_root, prefix=prefix, keep=keep, protect=(folder_name,))
        return {
            'folder': folder_name,
            'path': str(folder),
            'databases': records,
            'pruned': pruned,
            'freeBytesAfter': shutil.disk_usage(target_root).free,
        }


def main():
    parser = argparse.ArgumentParser(description='Create a verified gzipped rolling SQLite backup for jigsaw-mobile-v3.')
    parser.add_argument('--shared', type=pathlib.Path, default=DEFAULT_SHARED)
    parser.add_argument('--backup-dir', type=pathlib.Path, default=None)
    parser.add_argument('--prefix', default='daily-')
    parser.add_argument('--keep', type=int, default=3)
    parser.add_argument('--min-free-mib', type=int, default=DEFAULT_MIN_FREE_MIB)
    args = parser.parse_args()
    result = run_rolling_backup(
        args.shared,
        args.backup_dir,
        prefix=args.prefix,
        keep=args.keep,
        min_free_bytes=max(0, args.min_free_mib) * 1024 * 1024,
    )
    print(json.dumps(result))


if __name__ == '__main__':
    main()
