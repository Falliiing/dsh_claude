import type {Translate} from './locale';
import type {ImageLimits, ImageRef, Uploaded, Result} from './session';

export const imageTypes = ['image/png','image/jpeg','image/webp','image/gif'] as const;
export type ImageType = typeof imageTypes[number];
const suffixes: Record<string,ImageType> = {png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',jfif:'image/jpeg',webp:'image/webp',gif:'image/gif'};
export function imageType(file:Pick<File,'name'|'type'>):ImageType|undefined {
  const type = file.type?.toLowerCase().split(';')[0];
  if ((imageTypes as readonly string[]).includes(type)) return type as ImageType;
  if (type==='image/jpg' || type==='image/pjpeg') return 'image/jpeg';
  if (!type || type==='application/octet-stream' || type==='image/x-png') {
    const extension = file.name?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
    if (extension && Object.prototype.hasOwnProperty.call(suffixes,extension)) return suffixes[extension];
  }
}
export function formatBytes(bytes:number) {
  if (bytes<1024) return `${bytes} B`;
  if (bytes<1048576) return `${+(bytes/1024).toFixed(1)} KB`;
  return `${+(bytes/1048576).toFixed(1)} MB`;
}
export type Transfer = {stage:'preparing'|'uploading'|'sending';index?:number;count?:number;name?:string;loaded?:number;total?:number};
export type Progress = (v:Transfer)=>void;
type UploadProgress = (v:{loaded:number;total?:number})=>void;
export type UploadService = {
  upload(id:string,file:File,name:string,signal:AbortSignal,onProgress:UploadProgress):Promise<Result<Uploaded>>;
  uploadImage(id:string,file:File,type:string,name:string,signal:AbortSignal,onProgress:UploadProgress):Promise<Result<Uploaded>>;
};
export type DurableMedia = {type:'image';value:ImageRef}|{type:'file';value:{name:string;attachmentId:string;bytes:number}};
export type PendingMedia = {type:'image';value:{name?:string;previewUrl:string;width?:number;height?:number}}|Extract<DurableMedia,{type:'file'}>;
export const standardLimits:ImageLimits = {maxImagesPerMessage:20,maxImageBytes:50*1024*1024,maxMessageImageBytes:200*1024*1024,maxImageDimension:65535,maxImagePixels:64000000,mediaTypes:imageTypes};
export function checkFiles(files:readonly File[], limits:ImageLimits|undefined,t:Translate) {
  const cap = {...standardLimits,...limits};
  let count=0,total=0;
  for(const file of files) {
    const type=imageType(file);
    if (!type) continue;
    if (!file.size || !cap.mediaTypes.includes(type)) return `${file.name} · ${t('invalidImage')}`;
    if (file.size>cap.maxImageBytes) return `${file.name} · ${t('imageLimit')} (${formatBytes(cap.maxImageBytes)})`;
    if (++count>cap.maxImagesPerMessage) return `${t('numberLimit')} (${cap.maxImagesPerMessage})`;
    total+=file.size;
    if (total>cap.maxMessageImageBytes) return `${t('totalLimit')} (${formatBytes(cap.maxMessageImageBytes)})`;
  }
}
export function getTransferFiles(transfer:DataTransfer) {
  const files:File[]=[];
  let directories=false;
  const items=Array.from(transfer.items ?? []).filter(i=>i.kind==='file');
  const list=Array.from(transfer.files ?? []);
  if (!items.length) return {files:list,directories};
  items.forEach((item,index)=>{
    try {if (item.webkitGetAsEntry?.()?.isDirectory) {directories=true;return;}} catch { /* clipboard file, no entry */ }
    const file=item.getAsFile?.() ?? list[index];
    if (file) files.push(file);
  });
  return {files,directories};
}

// Reject even if a carrier ignores cancellation. Always disarm the timer and
// stop listening on settlement, including the early-acceptance path.
export function abortable<T>(work:Promise<T>,signal:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(signal.reason ?? new DOMException('Cancelled','AbortError'));
    const clean=()=>signal.removeEventListener('abort',stop);
    if(signal.aborted) stop(); else signal.addEventListener('abort',stop,{once:true});
    work.then(value=>{clean();resolve(value);},err=>{clean();reject(err);});
  });
}
export function watchdog(parent:AbortSignal|undefined,t:Translate,idleMs=60000) {
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const cancel=()=>controller.abort(new Error(t('cancelled')));
  if(parent?.aborted) cancel(); else parent?.addEventListener('abort',cancel,{once:true});
  const arm=(receipt=false)=>{
    clearTimeout(timer);
    if (!controller.signal.aborted) timer=setTimeout(()=>controller.abort(new Error(t(receipt?'sendTimeout':'uploadTimeout'))),receipt?120000:idleMs);
  };
  arm();
  return {signal:controller.signal, arm, dispose:()=>{clearTimeout(timer);parent?.removeEventListener('abort',cancel);}};
}

export async function uploadBatch(service:UploadService, id:string, files:readonly File[], signal:AbortSignal, progress:Progress, t:Translate) {
  const uploads:Uploaded[]=[];
  for (const [index,file] of files.entries()) {
    signal.throwIfAborted();
    const type=imageType(file);
    const name=file.name || (type ? `image-${index+1}.${type.split('/')[1]}` : `file-${index+1}`);
    let active=true;
    const report:UploadProgress=({loaded,total})=>{
      if(active && !signal.aborted) progress({stage:'uploading',name,index:index+1,count:files.length,loaded,total:total || file.size});
    };
    report({loaded:0});
    try {
      const result=await abortable(type ? service.uploadImage(id,file,type,name,signal,report) : service.upload(id,file,name,signal,report),signal);
      if(!result.ok) throw Error(result.error.message || t('uploadFailed'));
      if(!result.value.receiptId || (type && !result.value.image)) throw Error(t('uploadFailed'));
      uploads.push({...result.value,source:file});
    } catch(error) {
      throw Error(`${name} · ${error instanceof Error ? error.message : t('uploadFailed')}`);
    } finally {active=false;}
  }
  return uploads;
}
