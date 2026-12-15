<?php

namespace Tests\Feature;

use App\Ai\Agents\Assistant;
use App\Enums\TaskState;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Tests\Support\DeepSeek;
use Tests\TestCase;

class TasksAndMemoryTest extends TestCase
{
    use RefreshDatabase;

    public function test_guests_are_sent_to_login(): void
    {
        $this->get('/')->assertRedirect('/login');
        $this->get('/tasks')->assertRedirect('/login');
    }

    public function test_the_owner_can_log_in(): void
    {
        $user = User::factory()->create(['password' => 'correct-horse-battery']);

        $this->post('/login', ['email' => $user->email, 'password' => 'correct-horse-battery'])->assertRedirect('/');
        $this->assertAuthenticatedAs($user);
    }

    public function test_the_assistant_creates_a_task_with_steps_without_asking(): void
    {
        Http::fake(['api.deepseek.com/*' => Http::sequence([
            DeepSeek::toolCall('CreateTask', ['title' => 'Найти стоматолога', 'steps' => "- Найти клиники\n- Сравнить цены"]),
            DeepSeek::text('Завёл задачу.'),
        ])]);

        $user = User::factory()->create();
        Assistant::for($user)->prompt('Найди мне стоматолога');

        $task = $user->tasks()->sole();
        $this->assertSame('Найти стоматолога', $task->title);
        $this->assertSame(TaskState::Working, $task->state);
        $this->assertSame(['Найти клиники', 'Сравнить цены'], array_column($task->steps, 'text'));

        $this->actingAs($user)->get('/tasks')->assertOk()->assertSee('Найти стоматолога')->assertSee('В работе');
    }

    public function test_memory_keeps_who_said_it(): void
    {
        Http::fake(['api.deepseek.com/*' => Http::sequence([
            DeepSeek::toolCall('Remember', ['body' => 'Не назначать ничего до 10 утра', 'kind' => 'stated']),
            DeepSeek::text('Запомнил.'),
        ])]);

        $user = User::factory()->create();
        Assistant::for($user)->prompt('Никогда не ставь мне встречи до 10');

        $this->actingAs($user)->get('/memory')->assertSee('Не назначать ничего до 10 утра')->assertSee('сказал ты');
        $this->assertStringContainsString('Не назначать ничего до 10 утра', (string) (new Assistant($user))->instructions());
    }

    public function test_users_cannot_see_or_change_each_others_data(): void
    {
        $owner = User::factory()->create();
        $task = $owner->tasks()->create(['title' => 'Секрет', 'state' => TaskState::Working]);
        $memory = $owner->memories()->create(['kind' => 'stated', 'body' => 'Личное']);

        $other = User::factory()->create();
        $this->actingAs($other)->get('/tasks')->assertDontSee('Секрет');
        $this->actingAs($other)->patch(route('tasks.update', $task), ['state' => 'done'])->assertNotFound();
        $this->actingAs($other)->delete(route('memory.destroy', $memory))->assertNotFound();
    }

    public function test_payments_and_security_changes_cannot_be_switched_to_no_need_to_ask(): void
    {
        $user = User::factory()->create();

        $this->actingAs($user)
            ->put(route('settings.approvals'), ['auto_approve' => ['payment']])
            ->assertSessionHasErrors();

        $this->assertNull($user->fresh()->auto_approve);
    }
}
