import { auth } from './account.mjs';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.mjs';
import { financeTotals } from './finance-model.mjs';
import { recognizeReceipt } from './receipt-ocr.mjs?v=20261118-ocrfast';
const esc = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => new Intl.NumberFormat('ko-KR').format(n)+'원';
const labels = {submitted:'검토 대기',approved:'승인 완료',changes:'보완 요청',rejected:'반려'};
const button = (action,text,id='') => `<button type="button" class="button secondary compact" data-finance="${action}" data-id="${esc(id)}">${text}</button>`;
async function api(room,action,payload={}) {
  const token = await auth?.getAccessToken();
  if (!token) throw Error('로그인한 뒤 이용해 주세요.');
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/moa_finance_api`,{method:'POST',headers:{apikey:SUPABASE_PUBLISHABLE_KEY,Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({trip_id:room,action,payload})});
  const result = await response.json();
  if(result.code==='PGRST202') throw Error('공동 자금 기능을 준비하려면 Supabase에서 supabase/finance.sql을 적용해 주세요.');
  if(!response.ok || result._status) throw Error(result.error || '요청을 처리하지 못했어요. 연결과 설정을 확인해 주세요.');
  return result;
}
export function mountFinance(root,trip,account,{readOnly=false}={}) {
  if(!root) return;
  if(!account) {root.innerHTML='<section class="panel finance-dashboard"><span class="eyebrow">MOA · 공동자금 기록</span><h2>입금·지출·환급을 함께 기록해요</h2><p class="finance-intro">공동자금은 은행 계좌와 연결된 지갑이 아니라 입금과 사용 내역을 정리하는 장부예요. 실제 송금은 은행앱에서 진행해요.</p><p class="help">로그인하고 계정에 연결된 Space에서 지출을 제출·검토할 수 있어요. 개인 간 정산은 그대로 이용할 수 있어요.</p></section>';return;}
  let data, busy=false, timer, loadVersion=0;
  const person = id => trip.members.find(m=>m.id===id)?.name || '참여자';
  const showError = message => {const target=root.querySelector('[data-finance-error]');if(target)target.textContent=message;};
  const initial = '<section class="panel"><h2>지출·공동 자금</h2><p data-finance-error role="alert"></p><p role="status">내역을 불러오고 있어요…</p>'+button('refresh','다시 불러오기')+'</section>';
  root.innerHTML=initial;
  async function refresh() {
    if(!root.isConnected || busy || root.querySelector('dialog[open]'))return;
    const version=++loadVersion;
    try { const next=await api(trip.id,'list');if(!root.isConnected || busy || root.querySelector('dialog[open]') || version!==loadVersion)return;data=next;draw(); }
    catch(e){if(root.isConnected)showError(e.message);}
  }
  function draw(){
    const totals=financeTotals(data.entries,data.cash,data.memberId);
    const pendingReview=data.entries.filter(e=>e.status==='submitted');
    const pendingRefund=data.entries.filter(e=>e.status==='approved'&&e.payment==='personal'&&!data.cash.some(c=>c.entry_id===e.id));
    const otherEntries=data.entries.filter(e=>!pendingReview.includes(e)&&!pendingRefund.includes(e));
    const person=id=>trip.members.find(m=>m.id===id)?.name||'참여자';
    const entryHtml=e=>{
      const paid=data.cash.some(c=>c.entry_id===e.id);
      const duplicate=data.entries.some(other=>other.id!==e.id&&other.title===e.title&&other.amount===e.amount&&other.spent_on===e.spent_on&&other.status!=='rejected');
      const status=e.status==='approved'?(e.payment==='fund'?'승인 · 공동자금 반영':paid?'환급 완료 기록':'환급 대기'):labels[e.status];
      let actions='';
      if(e.has_receipt)actions+=button('receipt','영수증 보기',e.id);
      if(e.member_id===data.memberId&&['submitted','changes'].includes(e.status))actions+=button('edit','수정·다시 제출',e.id);
      if(data.manager&&e.status==='submitted')actions+=button('review','지출 검토',e.id);
      if(data.manager&&e.status==='approved'&&e.payment==='personal'&&!paid)actions+=button('pay','환급 완료 기록',e.id);
      return '<article class="finance-entry"><div class="finance-entry-head"><strong>'+esc(e.title)+' · '+money(e.amount)+'</strong><span class="status-pill finance-status '+esc(e.status)+'">'+esc(status)+'</span></div>'+
        '<p class="finance-entry-meta">'+esc(person(e.member_id))+' · '+esc(e.spent_on)+' · '+(e.payment==='personal'?'개인 결제':'공동자금 결제')+(e.event?' · '+esc(e.event):'')+'</p>'+
        '<p>'+esc(e.purpose)+'</p>'+
        (e.note?'<p class="warning">'+esc(e.note)+'</p>':'')+
        (duplicate?'<p class="warning">날짜·금액·이름이 같은 지출이 있어 중복 여부를 확인해 주세요.</p>':'')+
        (!e.has_receipt&&e.missing_reason?'<p class="help">영수증 미첨부 사유: '+esc(e.missing_reason)+'</p>':'')+
        (actions?'<div class="actions">'+actions+'</div>':'')+'</article>';
    };
    const empty=(text)=>'<div class="finance-empty"><span aria-hidden="true">✓</span><p>'+text+'</p></div>';
    const cashLabel={income:'입금',outflow:'기타 출금',reimbursement:'개인 지출 환급'};
    const cashRows=data.cash.length?data.cash.map(c=>'<div class="summary-row"><span>'+esc(c.title)+' · '+cashLabel[c.kind]+'</span><strong class="'+(c.kind==='income'?'cash-positive':'cash-negative')+'">'+(c.kind==='income'?'+':'−')+money(c.amount)+'</strong></div>').join(''):'<p class="help">아직 입출금 기록이 없어요. 실제 회비가 들어오면 입금 기록을 남겨 주세요.</p>';
    const managerSummary='<div class="finance-summary">'+
      '<div class="finance-balance-card"><small>공동자금 기록 잔액</small><strong>'+money(totals.balance)+'</strong><span>입금과 승인 지출을 기준으로 계산</span></div>'+
      '<div><small>환급 대기</small><strong>'+money(totals.pending)+'</strong><span>'+pendingRefund.length+'건 · 개인 돈으로 결제</span></div>'+
      '<div><small>검토 대기</small><strong>'+pendingReview.length+'건</strong><span>확인 후 승인·보완 요청</span></div></div>';
    const memberSummary='<div class="finance-summary">'+
      '<div><small>내 환급 대기</small><strong>'+money(totals.myPending)+'</strong><span>승인된 개인 결제 지출</span></div>'+
      '<div><small>내가 제출한 지출</small><strong>'+data.entries.length+'건</strong><span>상태와 처리 이력을 아래에서 확인</span></div></div>';
    let activity;
    if(data.manager){
      activity='<section class="finance-subsection"><div class="finance-subsection-heading"><h3>검토할 지출</h3><span>'+pendingReview.length+'건</span></div>'+
        (pendingReview.length?pendingReview.map(entryHtml).join(''):empty('검토를 기다리는 지출이 없어요.'))+'</section>'+
        '<section class="finance-subsection"><div class="finance-subsection-heading"><h3>개인 지출 환급</h3><span>'+pendingRefund.length+'건</span></div>'+
        '<p class="help">개인 돈으로 결제한 지출을 실제로 송금한 뒤, 해당 항목에서 완료를 기록해 주세요.</p>'+
        (pendingRefund.length?pendingRefund.map(entryHtml).join(''):empty('환급 대기 중인 지출이 없어요.'))+'</section>'+
        '<section class="finance-subsection"><h3>그 외 제출 내역</h3>'+
        (otherEntries.length?otherEntries.map(entryHtml).join(''):empty('아직 처리된 지출이 없어요.'))+'</section>'+
        '<section class="finance-subsection"><h3>공동자금 입출금 기록</h3><p class="help">공동자금으로 승인된 지출과 환급은 자동 반영돼요. 같은 지출을 다시 출금으로 입력하지 마세요.</p>'+cashRows+'</section>';
    }else{
      activity='<section class="finance-subsection"><div class="finance-subsection-heading"><h3>내 지출 제출 내역</h3><span>'+data.entries.length+'건</span></div>'+
        (data.entries.length?data.entries.map(entryHtml).join(''):empty('아직 제출한 지출이 없어요. 영수증과 사용 내역을 남겨 보세요.'))+'</section>';
    }
    root.innerHTML='<section class="panel finance-dashboard"><div class="section-title"><div><span class="eyebrow">MOA · 공동자금 기록</span><h2>모임비 입금부터 지출·환급까지</h2></div>'+button('refresh','새로고침')+'</div>'+
      '<p class="finance-intro">은행 계좌와 연결된 지갑이 아니에요. 실제로 받은 돈과 쓴 돈을 기록해 모임원끼리 잔액을 확인하는 장부예요.</p>'+
      (data.manager?managerSummary:memberSummary)+
      '<section class="finance-flow" aria-label="공동자금 이용 순서"><h3>이렇게 이용해요</h3><ol>'+
        '<li><span class="finance-step">1</span><div><strong>돈 모으기</strong><small>회비가 실제 들어오면 관리자가 입금 기록</small></div></li>'+
        '<li><span class="finance-step">2</span><div><strong>지출 제출</strong><small>영수증과 결제 방식을 골라 승인 요청</small></div></li>'+
        '<li><span class="finance-step">3</span><div><strong>환급 기록</strong><small>개인 결제는 은행앱 송금 후 완료 표시</small></div></li>'+
      '</ol><p class="finance-flow-note">공동자금으로 결제한 승인 지출은 잔액에서 자동 차감돼요. 은행 송금은 MOA가 실행하거나 확인하지 않아요.</p></section>'+
      '<div class="finance-action-grid"><article class="finance-action-card"><div><h3>지출을 기록할까요?</h3><p>내 돈으로 냈거나 공동자금으로 결제한 내역을 제출해요.</p></div>'+button('submit','＋ 지출 제출하기')+'</article>'+
      (data.manager?'<article class="finance-action-card"><div><h3>회비를 받았나요?</h3><p>실제 입금이 된 뒤에만 잔액에 추가해요.</p></div>'+button('cash','＋ 입금·출금 기록')+'</article>':'')+
      '</div><p data-finance-error class="form-error" role="alert"></p>'+activity+
      '<details class="finance-history"><summary>처리 이력 보기</summary>'+data.history.map(h=>'<p class="help">'+esc(new Date(h.created_at).toLocaleString('ko-KR'))+' · '+esc(person(h.actor))+' · '+esc(({submitted:'제출',approved:'승인',changes:'보완 요청',rejected:'반려',paid:'환급 기록',cash:'입출금 기록'})[h.action]||h.action)+' '+esc(h.note)+'</p>').join('')+'</details></section>';
    if(readOnly)root.querySelectorAll('[data-finance]').forEach(b=>{if(!['refresh','receipt'].includes(b.dataset.finance))b.remove();});
  }
  const field=(label,name,value='',extra='')=>`<label>${label}<input name="${name}" value="${esc(value)}" ${extra}></label>`;
  function dialog(title,content,save){
    const d=document.createElement('dialog');d.className='finance-dialog';
    d.innerHTML=`<form><h2>${title}</h2>${content}<p class="form-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button secondary" data-dismiss>닫기</button>${save?'<button class="button" type="submit">저장하기</button>':''}</div></form>`;
    root.append(d);d.showModal();
    const close=()=>{if(!busy){d.close();d.remove();}};
    d.querySelector('[data-dismiss]').onclick=close;
    d.addEventListener('cancel',e=>{e.preventDefault();close();});
    d.querySelector('form').onsubmit=async event=>{
      event.preventDefault();if(!save||busy)return;
      busy=true;d.querySelectorAll('button').forEach(b=>b.disabled=true);
      try{await save(new FormData(event.target));d.close();d.remove();busy=false;await refresh();}
      catch(e){d.querySelector('[role="alert"]').textContent=e.message;}
      finally{busy=false;d.querySelectorAll('button').forEach(b=>b.disabled=false);}
    };
  }
  root.addEventListener('click',async event=>{
    const b=event.target.closest('[data-finance]');if(!b||busy)return;
    const action=b.dataset.finance,entry=data?.entries.find(e=>e.id===b.dataset.id);
    try{
      if(readOnly&&!['refresh','receipt'].includes(action))return;
      if(action==='refresh')return await refresh();
      if(!data)return;
      if(action==='submit'||action==='edit'){
        const e=entry||{};
        dialog(entry?'지출 수정·다시 제출':'지출 제출',field('무엇을 결제했나요?','title',e.title,'required maxlength="100"')+field('금액 (원)','amount',e.amount,'type="number" min="1" max="1000000000" step="1" required')+field('사용 날짜','spent_on',e.spent_on||new Date().toLocaleDateString('sv-SE'),'type="date" required')+field('행사·분류 (선택)','event',e.event,'maxlength="100"')+field('사용 목적','purpose',e.purpose,'required maxlength="500"')+`<label>어떤 돈으로 결제했나요?<select name="payment"><option value="personal" ${e.payment==='personal'?'selected':''}>내 돈으로 결제 · 환급 신청</option><option value="fund" ${e.payment==='fund'?'selected':''}>공동자금으로 결제 · 잔액 차감</option></select></label><p class="help">개인 결제는 승인 후 실제 송금이 끝나면 관리자가 환급 완료를 기록해요. 공동자금 결제는 승인되면 잔액에서 자동 차감돼요.</p><label>영수증 사진 (선택)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" data-receipt-photo></label><p class="help">JPG·PNG·WebP, 최대 1.5MB. 사진을 선택하면 가게명·금액·날짜를 자동으로 읽어와요. 사진은 이 기기에서 인식하고, 인식된 내용은 저장 전에 직접 확인할 수 있어요. ${e.has_receipt?'새 사진을 선택하지 않으면 기존 영수증을 유지해요.':''}</p><p class="help" data-ocr-status role="status" aria-live="polite">영수증을 촬영하거나 사진을 선택해 주세요.</p>`+field('영수증 미첨부 사유','missing_reason',e.missing_reason,'maxlength="500"'),async form=>{
          const payload=Object.fromEntries([...form].filter(([k])=>k!=='photo'));payload.amount=Number(payload.amount);
          if(entry)Object.assign(payload,{id:e.id,revision:e.revision});
          const file=form.get('photo');
          if(file?.size){
            if(file.size>1572864||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('1.5MB 이하 JPG·PNG·WebP 사진을 선택해 주세요.');
            payload.receipt=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('사진을 읽지 못했어요.'));reader.readAsDataURL(file);});
          }
          await api(trip.id,'submit',payload);
        });
        const d=root.querySelector('dialog[open]');
        const photo=d?.querySelector('[data-receipt-photo]');
        const status=d?.querySelector('[data-ocr-status]');
        const saveButton=d?.querySelector('button[type="submit"]');
        photo?.addEventListener('change',async()=>{
          const file=photo.files?.[0];if(!file)return;
          if(file.size>1572864||!['image/jpeg','image/png','image/webp'].includes(file.type)){
            status.textContent='1.5MB 이하 JPG·PNG·WebP 사진을 선택해 주세요.';return;
          }
          status.textContent='사진을 읽고 있어요. 처음에는 인식 준비로 조금 더 걸릴 수 있어요.';
          if(saveButton)saveButton.disabled=true;
          try{
            const found=await recognizeReceipt(file,progress=>{
              if(status)status.textContent=`영수증을 읽고 있어요… ${Math.round(progress*100)}%`;
            });
            if(!d.isConnected)return;
            if(found.title)d.querySelector('[name="title"]').value=found.title;
            if(found.amount)d.querySelector('[name="amount"]').value=found.amount;
            if(found.spent_on)d.querySelector('[name="spent_on"]').value=found.spent_on;
            const missing=[];
            if(!found.title)missing.push('가게명');
            if(!found.amount)missing.push('금액');
            if(!found.spent_on)missing.push('날짜');
            status.textContent=missing.length?`인식이 끝났어요. ${missing.join('·')}은 직접 입력해 주세요. 모든 항목을 확인한 뒤 저장하세요.`:'인식이 끝났어요. 입력된 가게명·금액·날짜를 확인하고 저장하세요.';
          }catch(error){
            if(status)status.textContent='자동 인식에 실패했어요. 사진을 다시 선택하거나 내용을 직접 입력해 주세요.';
            console.error('Receipt OCR failed',error);
          }finally{if(saveButton?.isConnected)saveButton.disabled=false;}
        });
      }
      if(action==='review')dialog('지출 검토',`<p>${esc(entry.title)} · ${money(entry.amount)}</p><label>처리<select name="status"><option value="approved">승인</option><option value="changes">보완 요청</option><option value="rejected">반려</option></select></label>`+field('사유 (보완·반려 시 필수)','note','','maxlength="500"'),form=>api(trip.id,'review',{...Object.fromEntries(form),id:entry.id,revision:entry.revision}));
      if(action==='pay')dialog('환급 완료 기록',`<p>${esc(person(entry.member_id))}님에게 ${money(entry.amount)}을 실제 송금했나요?</p><p class="help">먼저 은행앱에서 이체한 뒤 기록해 주세요. MOA는 송금하지 않고 완료 사실만 남겨요.</p>`,()=>api(trip.id,'pay',{id:entry.id}));
      if(action==='cash')dialog('공동자금 입출금 기록',`<p class="help">실제 회비가 들어왔거나, 승인 지출·환급이 아닌 별도 출금이 있을 때 기록하세요. 은행 계좌에는 연결되지 않아요.</p><label>무엇을 기록할까요?<select name="kind"><option value="income">입금 · 회비·모임비 받은 돈</option><option value="outflow">기타 출금 · 별도 사용</option></select></label>`+field('내용','title','','required maxlength="100"')+field('금액 (원)','amount','','type="number" min="1" max="1000000000" step="1" required')+'<p class="help">승인된 공동자금 지출과 개인 환급은 자동 반영돼요. 다시 입력하면 잔액이 중복 차감돼요.</p>',form=>api(trip.id,'cash',{...Object.fromEntries(form),amount:Number(form.get('amount'))}));
      if(action==='receipt'){
        b.disabled=true;
        const result=await api(trip.id,'receipt',{id:entry.id});
        if(root.isConnected && /^data:image\/(jpeg|png|webp);base64,/.test(result.receipt||''))dialog('영수증',`<img class="finance-receipt" src="${esc(result.receipt)}" alt="제출한 영수증">`);
      }
    }catch(e){showError(e.message);}finally{b.disabled=false;}
  });
  refresh();
  timer=setInterval(()=>{if(!root.isConnected){clearInterval(timer);return;}if(!document.hidden)refresh();},10000);
}
