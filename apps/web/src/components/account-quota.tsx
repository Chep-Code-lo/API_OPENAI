"use client";
export interface QuotaWindow { name: string; usedPercent: number; resetsAt: string | null; windowMinutes?: number | null }
export function AccountQuota({ windows, minutes, now }: { windows: QuotaWindow[]; minutes?: number; now: number }) {
  const visible = windows.filter(window => minutes === undefined || window.windowMinutes === minutes);
  const fallbackLabel = minutes === 300 ? 'Giới hạn 5 giờ' : minutes === 10080 ? 'Giới hạn tuần' : 'Giới hạn sử dụng';
  if (!visible.length) return <div className="space-y-3"><h3 className="text-xs font-medium text-[var(--muted-fg)]">{fallbackLabel}</h3><p className="text-sm">Chưa có dữ liệu</p></div>;
  return <div className="min-w-0 space-y-4">{visible.map(window => {
    const used = Math.max(0, Math.min(100, window.usedPercent)), remaining = Number((100-used).toFixed(1));
    const reset = window.resetsAt ? new Date(window.resetsAt).getTime() : NaN;
    const expired = Number.isFinite(reset) && reset <= now;
    const totalMinutes = Math.max(0, Math.ceil((reset-now)/60000));
    const days=Math.floor(totalMinutes/1440), hours=Math.floor(totalMinutes%1440/60), mins=totalMinutes%60;
    const label=window.windowMinutes===300?'Giới hạn 5 giờ':window.windowMinutes===10080?'Giới hạn tuần':window.windowMinutes?`Giới hạn ${window.windowMinutes} phút`:'Kỳ chưa xác định';
    const color=remaining>20?'bg-emerald-500':remaining>5?'bg-amber-500':'bg-red-500';
    return <div key={window.name} className="min-w-0 space-y-3" title={window.name}>
      <div className="flex items-start justify-between gap-3"><div><h3 className="text-xs font-medium text-[var(--muted-fg)]">{label}</h3><div className="mt-1 text-2xl font-semibold tracking-tight">{expired?'Đến hạn reset':`${remaining}%`}<span className="ml-1 text-xs font-normal text-[var(--muted-fg)]">{expired?'':'còn lại'}</span></div></div><span className="text-[10px] text-[var(--muted-fg)] shrink-0">Đã dùng {Number(used.toFixed(1))}%</span></div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={remaining} className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]"><div className={`h-full rounded-full ${color}`} style={{width:`${remaining}%`}} /></div>
      <div className="space-y-1 text-[11px] text-[var(--muted-fg)]">
        <p>{expired?'Cập nhật quota để xác nhận':Number.isFinite(reset)?`Reset sau ${days?days+' ngày ':''}${hours} giờ ${mins} phút`:'Provider chưa công bố giờ reset'}</p>
        {Number.isFinite(reset)&&<p>{new Date(reset).toLocaleString('vi-VN',{hour12:false})}</p>}
        {visible.length>1&&<p className="break-all">{window.name}</p>}
      </div>
    </div>;
  })}</div>;
}
