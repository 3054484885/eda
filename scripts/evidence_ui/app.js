const byId=id=>document.getElementById(id);
const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
async function request(url){const response=await fetch(url);const data=await response.json();if(!response.ok||data.ok===false)throw Error(data.error||data.message||'基座检查失败');return data;}
request('/api/status').then(data=>{byId('status').textContent=`完整性检查通过 · ${data.store.records_checked} 条来源记录 · ${data.index.units} 个检索单元 · ${data.index.corpus_id.slice(0,16)}`;}).catch(error=>byId('status').textContent=error.message);
byId('search').addEventListener('submit',async event=>{event.preventDefault();byId('error').textContent='';byId('summary').textContent='正在检索…';try{const params=new URLSearchParams(new FormData(event.target));const data=await request('/api/search?'+params);byId('results').replaceChildren();byId('summary').textContent=`${data.results.length} 条候选 · ${data.elapsed_ms.toFixed(0)} ms · BM25 + 字符三元组排序融合`;for(const [i,row] of data.results.entries()){const card=el('article');card.append(el('h2',`${i+1}. ${row.metadata.title||row.heading||row.kind}`));card.append(el('small',`${row.source_kind} · ${row.kind} · ${row.status} · ${row.locator.page?'PDF 第 '+row.locator.page+' 页':'文本行 '+row.locator.line_start}`));card.append(el('pre',row.text));const button=el('button','查看原文与区域');button.addEventListener('click',()=>show(row));card.append(button);byId('results').append(card);}}catch(error){byId('error').textContent=error.message;byId('summary').textContent='';}});
function showSupport(panel,support){
  panel.append(el('h3',`${support.role||'primary'} · PDF 第 ${support.page} 页`));
  panel.append(el('pre',JSON.stringify(support,null,2)));
  if(!support.preview_record_id)return;
  const view=el('div');view.className='viewer';
  const image=el('img');image.alt='原始 PDF 页面预览';view.append(image);
  image.onload=()=>{
    if(!support.bbox)return;
    const [x0,y0,x1,y1]=support.bbox;
    const width=image.naturalWidth*72/90,height=image.naturalHeight*72/90;
    const box=el('div');box.className='box';
    Object.assign(box.style,{left:100*x0/width+'%',top:100*y0/height+'%',width:100*(x1-x0)/width+'%',height:100*(y1-y0)/height+'%'});
    view.append(box);
  };
  image.src='/asset/'+support.preview_record_id;
  panel.append(view);
}
async function show(row){
  try{
    const data=await request('/api/evidence/'+row.chunk_id);
    const current=data.evidence;
    const panel=byId('detail');panel.replaceChildren(el('h2','证据核对'));
    const link=el('a','打开原始文件');link.href='/asset/'+current.source_record_id;
    link.target='_blank';link.rel='noopener';panel.append(link);
    panel.append(el('p','字节与引文位置校验通过；参数含义与工程适用性仍需核对。审核声明未认证。'));
    panel.append(el('small','来源 SHA-256: '+current.source_sha256));
    if(current.kind==='field'){
      panel.append(el('p',`值状态：${current.value_state} · 身份：${current.identity_status} · 审核声明：${current.field.assessment}`));
      if(current.semantic_check){
        panel.append(el('p',`参数支持检查：${current.semantic_check.state}（规则结果，不代表工程验证）`));
        panel.append(el('pre',JSON.stringify(current.semantic_check,null,2)));
      }
    }
    if(current.table_evidence){
      const layout=current.table_evidence;
      panel.append(el('p',`表头：${layout.header_status} · 跨页候选：${layout.continuation_candidates.length}（待确认）`));
      panel.append(el('p','页上下文未分类；表头、工况与脚注适用性尚未做参数语义确认。'));
      if(layout.boundaries.length)panel.append(el('pre',JSON.stringify(layout.boundaries)));
    }
    const supports=data.supports??[{...current.locator,preview_record_id:current.preview_record_id}];
    if(!supports.length)panel.append(el('p',current.kind==='table'
      ?'未获得可引用文本；保留结构与单元格空值，需要原页核对。'
      :'此候选没有定位证据；保留 unknown，不代表 NC 或零。'));
    for(const support of supports)showSupport(panel,support);
    panel.append(el('pre',current.text));
  }catch(error){byId('error').textContent=error.message;}
}
