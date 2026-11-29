// Rysuje odznaki tieru nad kartami Mayhem. Dane i pozycje liczy proces główny.
const root=document.getElementById('root');
window.overlay.onBadges(badges=>{
  root.replaceChildren(...(badges||[]).map(b=>{
    const el=document.createElement('div');
    el.className='badge'+(b.recommended?' recommended':'');
    el.style.setProperty('--c',b.color);
    el.style.left=b.x+'px';el.style.top=b.y+'px';el.style.minWidth=b.width+'px';
    el.style.fontSize=Math.round(15*b.scale)+'px';
    const grade=document.createElement('span');grade.className='grade';grade.textContent=b.grade;
    el.append(grade);
    if(b.note){const note=document.createElement('span');note.className='note';note.textContent=(b.recommended?'★ ':'')+b.note;el.append(note);}
    return el;
  }));
});
