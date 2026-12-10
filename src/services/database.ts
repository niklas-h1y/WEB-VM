const DB_NAME="web-vm", DB_VERSION=2;
export type IsoRecord={id:string;name:string;size:number;addedAt:number;blob:Blob};
export type MachineRecord={id:string;name:string;isoId:string|null;ram:number;architecture?:"x86"|"x86_64";createdAt:number;lastUsed:number;diskSize:number};
export type DiskRecord={machineId:string;data:ArrayBuffer};
export type SnapshotRecord={machineId:string;data:ArrayBuffer;savedAt:number};
let connection:Promise<IDBDatabase>|undefined;
function db():Promise<IDBDatabase>{if(!connection)connection=new Promise((resolve,reject)=>{const r=indexedDB.open(DB_NAME,DB_VERSION);r.onupgradeneeded=()=>{const d=r.result;if(!d.objectStoreNames.contains("isos"))d.createObjectStore("isos",{keyPath:"id"});if(!d.objectStoreNames.contains("machines"))d.createObjectStore("machines",{keyPath:"id"});if(!d.objectStoreNames.contains("disks"))d.createObjectStore("disks",{keyPath:"machineId"});if(!d.objectStoreNames.contains("snapshots"))d.createObjectStore("snapshots",{keyPath:"machineId"});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});return connection;}
function request<T>(store:string,mode:IDBTransactionMode,action:(s:IDBObjectStore)=>IDBRequest):Promise<T>{return db().then(d=>new Promise((resolve,reject)=>{const tx=d.transaction(store,mode),r=action(tx.objectStore(store));r.onsuccess=()=>resolve(r.result as T);r.onerror=()=>reject(r.error);tx.onabort=()=>reject(tx.error);}));}
export const getAllIsos=()=>request<IsoRecord[]>("isos","readonly",s=>s.getAll());
export const getIso=(id:string)=>request<IsoRecord|undefined>("isos","readonly",s=>s.get(id));
export const putIso=(v:IsoRecord)=>request<IDBValidKey>("isos","readwrite",s=>s.put(v));
export const deleteIso=(id:string)=>request<undefined>("isos","readwrite",s=>s.delete(id));
export const getMachines=()=>request<MachineRecord[]>("machines","readonly",s=>s.getAll());
export const putMachine=(v:MachineRecord)=>request<IDBValidKey>("machines","readwrite",s=>s.put(v));
export const deleteMachine=async(id:string)=>{const d=await db();await new Promise<void>((resolve,reject)=>{const tx=d.transaction(["machines","disks","snapshots"],"readwrite");tx.objectStore("machines").delete(id);tx.objectStore("disks").delete(id);tx.objectStore("snapshots").delete(id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});};
export const getDisk=(id:string)=>request<DiskRecord|undefined>("disks","readonly",s=>s.get(id));
export const putDisk=(v:DiskRecord)=>request<IDBValidKey>("disks","readwrite",s=>s.put(v));
export const getSnapshot=(id:string)=>request<SnapshotRecord|undefined>("snapshots","readonly",s=>s.get(id));
export const putSnapshot=(v:SnapshotRecord)=>request<IDBValidKey>("snapshots","readwrite",s=>s.put(v));
export const deleteSnapshot=(id:string)=>request<undefined>("snapshots","readwrite",s=>s.delete(id));