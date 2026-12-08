-- 0044: Ask CircuitIQ failed on the live site with "cannot execute INSERT in a read-only transaction".
-- ai_context() was marked stable, so the API ran it read-only; the profit-and-loss and balance-sheet functions it
-- calls make sure the starter accounts exist (an insert the first time). Marked volatile it runs like they do.
alter function public.ai_context() volatile;
