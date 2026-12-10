import {deleteIso,getAllIsos,putIso,type IsoRecord} from "./database";
export function formatBytes(n:number):string{if(n<1024)return n+" B";const u=["KB","MB","GB","TB"];let v=n/1024,i=0;while(v>=1024&&i<u.length-1){v/=1024;i++;}return v.toFixed(v>=100?0:1)+" "+u[i];}
export async function importIso(file:File,progress:(n:number)=>void):Promise<IsoRecord>{
  const extension=file.name.toLowerCase().split(".").pop();
  if(extension!=="iso"&&extension!=="img")throw new Error("Choose an .iso or .img disk image.");
  if(!file.size)throw new Error("This disk image is empty.");
  if(extension==="img"&&file.size>512*1024*1024)throw new Error("IMG images are currently limited to 512 MB because the writable virtual disk is held in memory while running.");
  progress(5);
  // Store the browser-managed File/Blob directly. Do not call arrayBuffer():
  // large images (4 GB+) must not be copied into JavaScript memory during import.
  progress(35);
  const record:IsoRecord={id:crypto.randomUUID(),name:file.name,size:file.size,addedAt:Date.now(),blob:file,mediaType:extension==="img"?"img":"iso"};
  try{await putIso(record);}
  catch(e){if((e as DOMException).name==="QuotaExceededError")throw new Error("Browser storage quota exceeded. Free up site storage or use a browser with more available storage.");throw e;}
  progress(100);
  return record;
}
export async function listIsos(){return(await getAllIsos()).sort((a,b)=>b.addedAt-a.addedAt);}
export async function removeIso(id:string){await deleteIso(id);}
