<?php

namespace App\Http\Controllers;

use App\Ai\Agents\Assistant;
use App\Console\Commands\CheckIn;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Laravel\Ai\Contracts\ConversationStore;

class ChatController extends Controller
{
    public function index(Request $request, ConversationStore $store)
    {
        $user = $request->user();
        $conversationId = Assistant::for($user)->currentConversation();

        $messages = $conversationId === null ? collect() : DB::table(config('ai.conversations.tables.messages', 'agent_conversation_messages'))
            ->where('conversation_id', $conversationId)
            ->where('participant_id', $user->id)
            ->whereIn('role', ['user', 'assistant'])
            ->where('content', '!=', '')
            ->orderBy('created_at')
            ->orderBy('id')
            ->limit(200)
            ->get(['role', 'content', 'created_at'])
            ->reject(fn ($message) => str_starts_with($message->content, CheckIn::PREFIX)
                || trim($message->content) === CheckIn::NOTHING)
            ->values();

        $approvals = $conversationId === null ? [] : $store->pendingApprovalsFor($conversationId);

        return view('chat.index', [
            'messages' => $messages,
            'approvals' => $approvals,
            'actionLabels' => config('hamdam.actions'),
        ]);
    }

    /**
     * Stream the assistant's reply as server-sent events.
     */
    public function send(Request $request)
    {
        $data = $request->validate(['message' => ['required', 'string', 'max:8000']]);

        return Assistant::for($request->user())->stream($data['message']);
    }
}
