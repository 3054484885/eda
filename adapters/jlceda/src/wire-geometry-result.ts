/** Validate native partitions/references, without repeating native geometry. */
export function validateWireGeometry(value:unknown,request:{segments:Array<{id:string;group:string}>;points?:Array<{id:string;group:string}>}){
 const obj=(x:unknown,keys:string[]):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
 if(!obj(value,['groups','cross_group_intersections','electrical_connectivity'])||value.electrical_connectivity!=='not-verified'||!Array.isArray(value.groups)||!Array.isArray(value.cross_group_intersections)||value.cross_group_intersections.length>65536)throw new Error('Invalid wire geometry');
 const members=new Map([...request.segments,...(request.points??[])].map(s=>[s.id,s.group]));
 const expectedGroups=new Set(members.values()),groups=new Set<string>(),seen=new Set<string>();
 for(const g of value.groups){
  if(!obj(g,['group','components'])||typeof g.group!=='string'||!expectedGroups.has(g.group)||groups.has(g.group)||!Array.isArray(g.components)||!g.components.length)throw new Error('Invalid geometry group');
  groups.add(g.group);
  for(const part of g.components){if(!Array.isArray(part)||!part.length)throw new Error('Empty geometry component');for(const id of part){if(typeof id!=='string'||seen.has(id)||members.get(id)!==g.group)throw new Error('Invalid partition member');seen.add(id);}}
 }
 if(seen.size!==members.size||groups.size!==expectedGroups.size)throw new Error('Incomplete wire partition');
 const pairs=new Set<string>();
 for(const x of value.cross_group_intersections){
  if(!obj(x,['a_id','a_group','b_id','b_group','kind','bounds'])||typeof x.a_id!=='string'||typeof x.b_id!=='string'||x.a_id===x.b_id||typeof x.a_group!=='string'||typeof x.b_group!=='string'||x.a_group===x.b_group||members.get(x.a_id)!==x.a_group||members.get(x.b_id)!==x.b_group||!['collinear-overlap','endpoint-endpoint','endpoint-interior','interior-crossing'].includes(x.kind)||!Array.isArray(x.bounds)||x.bounds.length!==2||!x.bounds.every((p:unknown)=>Array.isArray(p)&&p.length===2&&p.every(v=>typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=10000000)))throw new Error('Invalid cross-group reference');
  if(x.bounds[0][0]>x.bounds[1][0]||x.bounds[0][1]>x.bounds[1][1])throw new Error('Invalid intersection bounds');
  const pair=JSON.stringify([x.a_id,x.b_id].sort());if(pairs.has(pair))throw new Error('Duplicate geometry pair');pairs.add(pair);
 }
}
