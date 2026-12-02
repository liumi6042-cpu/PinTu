import type {PlatformConfig} from './ports';

const localArtwork=/^assets\/puzzles\/[a-z0-9-]+-(?:thumbnail|optimized|play|thumb2x)-[a-f0-9]{12}\.webp$/;
export function isBundledArtworkFile(path:string,config:PlatformConfig):boolean{
 return config.id==='taptap'&&localArtwork.test(path)&&!!config.bundledArtwork&&Object.values(config.bundledArtwork).includes(path);
}

export function bundledArtworkPath(path:string,config:PlatformConfig):string|null{
 if(!path||path.startsWith('//')||config.id!=='taptap'||!config.bundledArtwork)return null;
 let key=path;
 if(isBundledArtworkFile(path,config))return path;
 if(/^https?:\/\//i.test(path)){
  const candidates=[config.assetBase,config.apiBase.replace(/\/$/,'')+'/assets',config.primaryAssetBase,config.primaryApiBase?config.primaryApiBase.replace(/\/$/,'')+'/assets':undefined,config.fallbackAssetBase,config.fallbackApiBase?config.fallbackApiBase.replace(/\/$/,'')+'/assets':undefined].filter((value):value is string=>typeof value==='string'&&!!value).map(value=>value.replace(/\/$/,''));
  const matchedPrefix=candidates.find(prefix=>path.startsWith(prefix+'/'));
  if(matchedPrefix)key=path.slice(matchedPrefix.length);
  else{
   try{
    const url=new URL(path);
    const origins=new Set([config.apiBase,config.primaryApiBase,config.fallbackApiBase].filter((value):value is string=>typeof value==='string'&&!!value).map(value=>{try{return new URL(value).origin;}catch{return '';}}).filter(Boolean));
    if(!origins.has(url.origin)||url.search||url.hash)return null;
    key=url.pathname;
   }catch{return null;}
  }
 }
 key='/'+key.replace(/^\/+/, '');
 if(!/^\/puzzles\/[a-z0-9-]+-(?:thumbnail|optimized|play)-[a-f0-9]{12}\.webp$/.test(key))return null;
 const local=config.bundledArtwork[key];
 return local&&(local==='assets'+key||/^assets\/puzzles\/[a-z0-9-]+-thumb2x-[a-f0-9]{12}\.webp$/.test(local))?local:null;
}
