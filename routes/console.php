<?php

use Illuminate\Support\Facades\Schedule;

$timezone = config('hamdam.timezone');

Schedule::command('hamdam:check-in --brief')
    ->dailyAt(config('hamdam.morning_brief_at'))
    ->timezone($timezone)
    ->withoutOverlapping();

foreach (config('hamdam.check_ins_at') as $time) {
    Schedule::command('hamdam:check-in')
        ->dailyAt(trim($time))
        ->timezone($timezone)
        ->withoutOverlapping();
}

Schedule::command('horizon:snapshot')->everyFiveMinutes();
