/** Open exactly one document through the host API; pin the returned tab. */
export function buildDocumentOpenScript(project: string, uuid: string, type: 1 | 3) {
  if (!/^[0-9a-f]{64}$/u.test(project) || !/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/u.test(uuid) || (type !== 1 && type !== 3))
    throw Error('Invalid document open identity');
  return `const {project,uuid,type}=${JSON.stringify({project,uuid,type})};
const pm=eda.dmt_Project, editor=eda.dmt_EditorControl;
let projectReady=false;
for (let i=0; i<28; i++) {
  const info=await pm.getCurrentProjectInfo();
  if (info?.uuid != null && info.uuid !== project) throw Error('Document project is not active');
  if (info?.uuid === project && await pm.getReadyState(project) === 'ready') {projectReady=true;break;}
  await new Promise(resolve => setTimeout(resolve, 150));
}
if (!projectReady) throw Error('Expected project did not become active and ready');
const tab=await editor.openDocument(uuid);
if (typeof tab !== 'string' || !tab.trim() || tab.length > 256) throw Error('Document open returned no usable tab');
for (let i=0; i<24; i++) {
  const state=await editor.getDocumentReadyState(tab);
  if (state === 'ready') {
    const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if (d?.uuid === uuid && d.parentProjectUuid === project && d.documentType === type && d.tabId === tab) {
      if (type === 3) {
        const pcb=await eda.dmt_Pcb.getCurrentPcbInfo();
        if (pcb?.uuid !== uuid || pcb.parentProjectUuid !== project || pcb.itemType !== 'PCB')
          throw Error('Opened PCB identity does not match');
      }
      return {uuid,project,type,tab};
    }
  } else if (state !== 'notLoaded' && state !== 'loading') throw Error('Opened document readiness failed');
  await new Promise(resolve => setTimeout(resolve, 150));
}
throw Error('Opened document is not ready and active on the expected tab');`;
}
