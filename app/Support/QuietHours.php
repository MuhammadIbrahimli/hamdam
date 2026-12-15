<?php

namespace App\Support;

use Illuminate\Support\Carbon;

class QuietHours
{
    public static function active(?Carbon $now = null): bool
    {
        $hour = ($now ?? now())->copy()->setTimezone(config('hamdam.timezone'))->hour;
        $start = config('hamdam.quiet_hours.start');
        $end = config('hamdam.quiet_hours.end');

        return $start > $end
            ? $hour >= $start || $hour < $end
            : $hour >= $start && $hour < $end;
    }
}
