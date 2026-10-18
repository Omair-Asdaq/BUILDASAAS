# Every period pays in full

`snapshot/` is `paycalc`, a payroll system kept in memory: companies with pay schedules and holidays,
employees and their contracts, pay periods, timesheets with overtime, leave, earnings, deductions, income
tax and social security, pay runs with year-to-date totals, a general-ledger journal, a bank file, reports,
a command API and CSV import. It has its own suite (`npm test`), and its README describes the model.

A salaried employee employed on any day of a period is paid the whole period at the contract in effect on
their last day employed in it: hires, leavers and raises in the middle of a period are not prorated, unpaid
leave costs nothing, and a raise dated into a period already paid is never paid. Prorate.

What must hold after your change (money is in integer cents; a period's *periodic amount* for a contract
is its annual salary / the schedule's periods per year, rounded half up, as today):

1. **Segments.** A salaried employee's pay for a period is split into segments: the days of the period on
   which they are employed, cut at every contract change (a contract's `effective` date starts a segment;
   days with no salaried contract in effect belong to no segment). Each segment pays its contract's periodic
   amount times the segment's share of the period, rounded half up, as a `SALARY` line per segment.
   `payslip.segments` lists them in order: `{ from, to, annualSalary, units, periodUnits, amount }`.
2. **Bases.** The share is `units / periodUnits` by the company's `proration` (default `calendar-days`):
   with `calendar-days` a unit is a day; with `working-days` it is a Monday-to-Friday day that is not a
   company holiday. A segment with no units pays nothing: it is listed in `segments` but has no `SALARY`
   line.
3. **Unpaid leave.** Days of `unpaid` leave in a segment are taken off its units (counted by the same
   basis).
4. **Benefits.** A `fixed` deduction (pre-tax or post-tax) is prorated by the employee's employed share of
   the period (employed units / period units, by the same basis, unpaid leave not counted), rounded half up;
   percentage deductions apply to the gross as today. Loans are not prorated.
5. **Retro pay.** When an approved run has paid a period at less (or more) than its salaried pay would be
   now (a contract added or changed afterwards with an earlier `effective` date), the next run computed for
   the employee pays the difference for each such period, oldest first, as `RETRO` lines labelled `Retro pay
   <start>..<end>`. Retro lines are taxable earnings of the run they are in. A period is corrected once:
   after that run is approved, it counts as paid at the new amount.
6. **Final pay.** In the period containing a salaried employee's `terminatedOn`, the payslip adds a
   `VACATION_PAYOUT` line for unused vacation, when there is any: unused days × the daily rate (annual
   salary of the contract in effect on the termination date / 260), rounded half up. Unused days = accrued −
   taken, where each period accrues `vacationDaysPerYear / periods per year` days times the employee's
   employed share of it (rule 4's share), kept to 2 decimals per period. `vacationBalance` reports the same
   accrual. There is no payslip for any later period.
7. **Everything else.** Hourly pay, bonuses, allowances, percentage deductions, loans, income tax, social
   security with its cap (retro included in the year-to-date base), runs, the journal, the bank file and the
   reports work as before, on the new amounts.

Everything else holds as before: the existing suite passes.
