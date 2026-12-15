<?php

namespace Tests\Unit;

use App\Models\User;
use App\Support\ActionPolicy;
use App\Support\QuietHours;
use Illuminate\Support\Carbon;
use Tests\TestCase;

class PolicyTest extends TestCase
{
    public function test_payments_always_ask_even_if_the_setting_says_otherwise(): void
    {
        $user = new User(['auto_approve' => ['payment', 'account_security', 'send_message']]);

        $this->assertTrue(ActionPolicy::requiresApproval($user, 'payment'));
        $this->assertTrue(ActionPolicy::requiresApproval($user, 'account_security'));
        $this->assertFalse(ActionPolicy::requiresApproval($user, 'send_message'));
        $this->assertTrue(ActionPolicy::requiresApproval($user, 'public_post'));
    }

    public function test_quiet_hours_wrap_past_midnight_in_the_owner_time_zone(): void
    {
        $this->assertTrue(QuietHours::active(Carbon::parse('2026-12-15 23:30', 'Asia/Baku')));
        $this->assertTrue(QuietHours::active(Carbon::parse('2026-12-15 08:59', 'Asia/Baku')));
        $this->assertFalse(QuietHours::active(Carbon::parse('2026-12-15 09:00', 'Asia/Baku')));
        $this->assertFalse(QuietHours::active(Carbon::parse('2026-12-15 14:00', 'Asia/Baku')));
    }
}
