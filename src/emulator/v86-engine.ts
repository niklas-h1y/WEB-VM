import {getDisk,putDisk,type MachineRecord} from "../services/database";
declare global{interface Window{V86?:new(options:Record<string,unknown>)=>V86Instance;V86Starter?:new(options:Record<string,unknown>)=>V86Instance}}
export type V86Instance={add_listener(event:string,callback:(data?:unknown)=>void):void;stop():Promise<void>;run():Promise<void>;restart():void;screen_go_fullscreen():void;save_state(callback:(state:ArrayBuffer)=>void):void;};
const BASE="https://copy.sh/v86/";let runtime:Promise<void>|undefined;
function loadRuntime():Promise<void>{if(window.V86||window.V86Starter)return Promise.resolve();if(!runtime)runtime=new Promise((resolve,reject)=>{const s=document.createElement("script");s.src=BASE+"build/libv86.js";s.onload=()=>window.V86||window.V86Starter?resolve():reject(new Error("v86 runtime loaded without its API."));s.onerror=()=>reject(new Error("Could not load v86. Check your internet connection or content blockers."));document.head.append(s);});return runtime;}
export class V86Engine{
 private emulator?:V86Instance;private diskBuffer?:ArrayBuffer;private machineId?:string;
 async start(o:{screen:HTMLElement;iso:Blob;machine:MachineRecord;onStatus:(s:string)=>void;onError:(s:string)=>void}):Promise<void>{
  await loadRuntime();const buffer=await o.iso.arrayBuffer(),Starter=window.V86??window.V86Starter;if(!Starter)throw new Error("v86 API unavailable.");
  const saved=await getDisk(o.machine.id);this.diskBuffer=saved?.data??new ArrayBuffer(Math.max(16,o.machine.diskSize||64)*1024*1024);this.machineId=o.machine.id;
  const vm=new Starter({wasm_path:BASE+"build/v86.wasm",memory_size:o.machine.ram*1024*1024,vga_memory_size:8*1024*1024,screen_container:o.screen,bios:{url:BASE+"bios/seabios.bin"},vga_bios:{url:BASE+"bios/vgabios.bin"},cdrom:{buffer},hda:{buffer:this.diskBuffer},autostart:true,disable_speaker:true,disable_mouse:false});
  this.emulator=vm;vm.add_listener("emulator-ready",()=>o.onStatus("Running"));vm.add_listener("download-progress",()=>o.onStatus("Loading emulator assets…"));vm.add_listener("emulator-started",()=>o.onStatus("Booting guest…"));vm.add_listener("emulator-stopped",()=>o.onStatus("Stopped"));vm.add_listener("error",e=>o.onError(String(e??"Emulator error")));
 }
 async pause():Promise<void>{await this.emulator?.stop();}\n async resume():Promise<void>{await this.emulator?.run();}\n async stop():Promise<void>{await this.emulator?.stop();this.emulator=undefined;if(this.diskBuffer&&this.machineId)await putDisk({machineId:this.machineId,data:this.diskBuffer});}
 restart(){this.emulator?.restart();}
 fullscreen(){this.emulator?.screen_go_fullscreen();}
 saveState():Promise<ArrayBuffer>{return new Promise((resolve,reject)=>{if(!this.emulator)return reject(new Error("No running virtual machine."));this.emulator.save_state(resolve);});}
}