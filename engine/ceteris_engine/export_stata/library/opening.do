@title
*
* Ceteris wrote this from the project file, for Stata 17 or later. It reads each dataset from data/ as Ceteris loaded
* it, rebuilds each run's Clean steps and built terms from the recipes that run used, estimates every run in the order
* it was made and runs its tests again. Run the whole file in the unzipped project folder, beside data/. It clears
* Stata's memory first.
*
* Where the data can't give a standard error or a test, Ceteris says so and gives no number. Stata may still print one,
* but not for a coefficient that one cluster's rows alone identify or a test that too few clusters decide: the do-file
* leaves those out and says so.

version 17
clear all
set varabbrev off
