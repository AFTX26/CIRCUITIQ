-- The schedule shows crews as rows across the days. A crew's kind of work colors its row, and its headcount is what
-- the manpower line under the schedule adds up: people booked on a day against people there are.
alter table public.crews add column specialty text not null default '';
alter table public.crews add column headcount int not null default 1 check (headcount between 1 and 500);
