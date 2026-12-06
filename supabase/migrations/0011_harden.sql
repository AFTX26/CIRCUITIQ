-- Pin the search path on the three helpers that didn't have one (flagged by Supabase's security advisor).
alter function public._job_phase_stamp() set search_path = public;
alter function public._wo_label(public.work_orders) set search_path = public;
alter function public._wo_money_open(public.work_orders) set search_path = public;
