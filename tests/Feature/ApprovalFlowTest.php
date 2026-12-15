<?php

namespace Tests\Feature;

use App\Ai\Agents\Assistant;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Tests\Support\DeepSeek;
use Tests\TestCase;

class ApprovalFlowTest extends TestCase
{
    use RefreshDatabase;

    protected array $email = ['to' => 'friend@example.com', 'subject' => 'Привет', 'body' => 'Встретимся завтра?'];

    public function test_an_email_waits_for_the_owner_button_and_is_sent_only_after_it(): void
    {
        Mail::fake();
        Http::fake(['api.deepseek.com/*' => Http::sequence([
            DeepSeek::toolCall('SendEmail', $this->email),
            DeepSeek::text('Отправил.'),
        ])]);

        $user = User::factory()->create();
        $paused = Assistant::for($user)->prompt('Напиши другу');

        $this->assertTrue($paused->hasPendingApprovals());
        $this->assertDatabaseCount('outbox_messages', 0);

        $this->actingAs($user)->get('/')->assertOk()->assertSee('Жду твою кнопку')->assertSee('friend@example.com');

        $this->actingAs($user)
            ->post(route('approvals.decide', 'call_1'), ['decision' => 'approve'])
            ->assertRedirect(route('chat'));

        $this->assertDatabaseHas('outbox_messages', ['user_id' => $user->id, 'to' => 'friend@example.com']);
    }

    public function test_a_rejected_email_is_not_sent(): void
    {
        Mail::fake();
        Http::fake(['api.deepseek.com/*' => Http::sequence([
            DeepSeek::toolCall('SendEmail', $this->email),
            DeepSeek::text('Хорошо, не отправляю.'),
        ])]);

        $user = User::factory()->create();
        Assistant::for($user)->prompt('Напиши другу');

        $this->actingAs($user)->post(route('approvals.decide', 'call_1'), ['decision' => 'reject']);

        $this->assertDatabaseCount('outbox_messages', 0);
    }

    public function test_another_user_cannot_approve_someone_elses_action(): void
    {
        Mail::fake();
        Http::fake(['api.deepseek.com/*' => Http::sequence([DeepSeek::toolCall('SendEmail', $this->email)])]);

        $owner = User::factory()->create();
        Assistant::for($owner)->prompt('Напиши другу');

        $stranger = User::factory()->create();
        $this->actingAs($stranger)->post(route('approvals.decide', 'call_1'), ['decision' => 'approve'])->assertNotFound();

        $this->assertDatabaseCount('outbox_messages', 0);
    }

    public function test_an_owner_can_switch_emails_to_no_need_to_ask(): void
    {
        Mail::fake();
        Http::fake(['api.deepseek.com/*' => Http::sequence([
            DeepSeek::toolCall('SendEmail', $this->email),
            DeepSeek::text('Отправил.'),
        ])]);

        $user = User::factory()->create(['auto_approve' => ['send_message']]);
        $response = Assistant::for($user)->prompt('Напиши другу');

        $this->assertFalse($response->hasPendingApprovals());
        $this->assertDatabaseHas('outbox_messages', ['user_id' => $user->id]);
    }
}
