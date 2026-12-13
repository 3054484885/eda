import json,base64,zipfile,io,hashlib,os
from pathlib import Path
root=Path('.')/'.runtime'/'github-publish-review' if False else Path('.')
# cwd is github-publish-review
runs=['lceda-4128-library-import-66','lceda-4128-library-import-67']
rows=[]
for d in runs:
 p=Path('.runtime')/d/'editor-observation.json'; x=json.loads(p.read_text(encoding='utf-8')); ex=x['handshake']['payload']['project_export']; b=base64.b64decode(ex['file']['base64']); arch=hashlib.sha256(b).hexdigest();
 with zipfile.ZipFile(io.BytesIO(b)) as z: epru_name=next(n for n in z.namelist() if n.endswith('.epru')); text=z.read(epru_name).decode('utf-8');
 rec=[]; allowed=[]
 for i,line in enumerate([q for q in text.splitlines() if q.strip()]):
  row=line[:-1] if line.endswith('|') else line; shell_s,payload_s=row.split('||',1); shell=json.loads(shell_s); payload=json.loads(payload_s) if payload_s else None
  if shell.get('type')=='DOCHEAD' and isinstance(payload,dict):
   rec.append({'index':i+1,'type':shell.get('type'),'docType':payload.get('docType'),'uuid':payload.get('uuid'),'client':payload.get('client'),'version':payload.get('version'),'updateTime':payload.get('updateTime')})
 rows.append({'run':d,'archive_sha256':arch,'archive_size':len(b),'epru_name':epru_name,'epru_sha256':hashlib.sha256(text.encode()).hexdigest(),'records':rec,'text':text})
a,b=rows
changes=[]; nonclient=[]
la=[q for q in a['text'].splitlines() if q.strip()]; lb=[q for q in b['text'].splitlines() if q.strip()]
for i,(x,y) in enumerate(zip(la,lb),1):
 xx=x[:-1] if x.endswith('|') else x; yy=y[:-1] if y.endswith('|') else y; sx,px=xx.split('||',1); sy,py=yy.split('||',1); sx=json.loads(sx); sy=json.loads(sy); px=json.loads(px) if px else None; py=json.loads(py) if py else None
 if sx.get('type')=='DOCHEAD' and sy.get('type')=='DOCHEAD' and isinstance(px,dict) and isinstance(py,dict):
  for k in ['client','version','updateTime']:
   if px.get(k)!=py.get(k): changes.append({'index':i,'docType':px.get('docType'),'uuid':px.get('uuid'),'field':k,'before':px.get(k),'after':py.get(k)})
  qx={k:v for k,v in px.items() if k not in ['client','version','updateTime']}; qy={k:v for k,v in py.items() if k not in ['client','version','updateTime']}
  if qx!=qy: nonclient.append({'index':i,'docType':px.get('docType'),'uuid':px.get('uuid')})
 else:
  if sx!=sy or px!=py: nonclient.append({'index':i,'reason':'non-DOCHEAD-record-difference','before_type':sx.get('type'),'after_type':sy.get('type')})
report={'schema_version':1,'kind':'jlceda-epru-cross-process-evidence','runs':[{'run':q['run'],'archive_sha256':q['archive_sha256'],'archive_size':q['archive_size'],'epru_sha256':q['epru_sha256'],'dochead_records':q['records']} for q in rows], 'record_count_before':len(la),'record_count_after':len(lb),'client_revision_changes':changes,'nonclient_differences':nonclient,'normalization_rule':['DOCHEAD payload top-level client','DOCHEAD payload top-level version','DOCHEAD payload top-level updateTime'],'conclusion':{'same_record_count':len(la)==len(lb),'client_changes_only_on_same_dochead_records':len(nonclient)==0,'nonclient_difference_count':len(nonclient),'client_change_count':len(changes),'save_authorization':False}}
out=Path('.runtime')/runs[1]/'epru-cross-process-evidence.json'; out.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8'); print(json.dumps({'output':str(out),'record_count':len(la),'client_changes':len(changes),'nonclient_differences':len(nonclient),'archives':[q['archive_sha256'] for q in rows]},ensure_ascii=False))

