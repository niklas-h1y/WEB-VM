import {deleteIso,getAllIsos,putIso,type IsoRecord} from "./database";
export function formatBytes(n:number):string{if(n<1024)return n+" B";const u=["KB","MB","GB","TB"];let v=n/1024,i=0;while(v>=1024&&i<u.length-1){v/=1024;i++;}return v.toFixed(v>=100?0:1)+" "+u[i];}
export async function importIso(file:File,progress:(n:number)=>void):Promise<IsoRecord>{
  if(!file.name.toLowerCase().endsWith(".iso"))throw new Error("Choose a file with the .iso extension.");
  if(!file.size)throw new Error("This ISO file is empty.");
  progress(5);
  // Materialize the selected file while its browser file handle is still valid.
  // Persist a fresh Blob rather than a slice that may retain a stale file-backed reference
  // on some mobile browsers after the picker has closed.
  let bytes:ArrayBuffer;
  try{bytes=await file.arrayBuffer();}
  catch(e){throw new Error("Could not read the selected ISO. Reopen the file picker and choose the ISO again.");}
  progress(65);
  const storedBlob=new Blob([bytes],{type:"application/octet-stream"});
  const record:IsoRecord={id:crypto.randomUUID(),name:file.name,size:file.size,addedAt:Date.now(),blob:storedBlob};
  try{await putIso(record);}
  catch(e){if((e as DOMException).name==="QuotaExceededError")throw new Error("Browser storage quota exceeded. Free up site storage or use a browser with more available storage.");throw e;}
  progress(100);
  return record;
}
export async function listIsos(){return(await getAllIsos()).sort((a,b)=>b.addedAt-a.addedAt);}
export async function removeIso(id:string){await deleteIso(id);}
