# paycalc

A payroll system kept in memory. Money is integer cents throughout.

## Model

A company pays on a schedule (`monthly`, `semi-monthly`, `biweekly` or `weekly`) and keeps a holiday
calendar. Employees have a hire date, maybe a termination date, and a history of contracts (salaried by
annual salary, or hourly by rate), each effective from a date.

## Pay

For each period a pay run computes payslips. A salaried employee employed on any day of the period earns
the contract's periodic amount (annual salary / periods per year), taken from the contract in effect on
their last day employed in the period. Hourly employees earn their timesheet hours, with overtime past 40
hours a week at time and a half. Bonuses and allowances are added; pre-tax deductions come off before income
tax (annualised brackets) and social security (a rate up to a yearly cap); post-tax deductions and loans
come off after. Approving a run adds its payslips to the year-to-date totals.
