export function durationLabel(seconds) {
  if(!Number.isFinite(seconds)||seconds<0)return 'Calculando…';
  const s=Math.ceil(seconds);return s>=60?`${Math.floor(s/60)} min ${s%60} s`:`${s} s`;
}
export function progressView(p) {
  const total = Math.max(1, p.fileTotal || 1);
  const index = p.fileIndex || 0;
  const done = index + (p.committed ? 1 : 0);
  const part = p.committed ? 1 : Math.max(0,Math.min(.99,Number(p.fraction)||0));
  const fraction = (index + part) / total;
  const percent = done === total ? 100 : Math.min(99,Math.floor(fraction*100));
  const seconds = (p.committed ? p.elapsedSeconds : p.completedSeconds) || 0;
  const average = done ? seconds/done : 0;
  const remaining = average*(total-done) - Math.max(0,(p.elapsedSeconds||0)-seconds);
  const phase = p.committed ? 'Guardada' : ({
    preparing:'Abriendo original', developing:'Revelando', encoding:'Codificando', finalizing:'Guardando',
  }[p.phase] || 'Procesando');
  return {
    encoder:'', fallback:'',
    fraction, headline:`Foto ${index+1} de ${total} · ${percent} % · ${phase}`,
    filename:p.fileName || '',
    speed:average>0 && total>1 ? (60/average).toFixed(1)+' fotos/min' : '',
    eta:average>0 && remaining>0 && done<total ? 'Quedan aprox. '+durationLabel(remaining) : '',
    elapsed:'Transcurrido · '+durationLabel(p.elapsedSeconds),
  };
}

export function exportSummary(results) {
  return results.length === 1 ? '1 archivo exportado' : results.length+' archivos exportados';
}
