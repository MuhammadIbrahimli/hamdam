<?php

namespace Tests\Feature;

use App\Ai\Agents\Assistant;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ChatStreamTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_message_streams_back_as_server_sent_events(): void
    {
        Assistant::fake(['Привет! Чем помочь?']);

        $user = User::factory()->create();
        $response = $this->actingAs($user)->postJson(route('chat.send'), ['message' => 'Привет']);

        $response->assertOk();
        $this->assertStringContainsString('text/event-stream', $response->headers->get('Content-Type'));
        $body = $response->streamedContent();
        $this->assertStringContainsString('text_delta', $body);
        $this->assertStringContainsString('[DONE]', $body);
    }
}
