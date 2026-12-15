<?php

namespace App\Http\Controllers;

use App\Ai\Agents\Assistant;
use Illuminate\Http\Request;
use Laravel\Ai\Approvals\Decision;
use Laravel\Ai\Approvals\Decisions;
use Laravel\Ai\Contracts\ConversationStore;

/**
 * The owner's button. Only this controller resumes a paused action, and
 * only for a tool call that is still waiting in the owner's own conversation.
 */
class ApprovalController extends Controller
{
    public function decide(Request $request, ConversationStore $store, string $toolCallId)
    {
        $data = $request->validate(['decision' => ['required', 'in:approve,reject']]);

        $user = $request->user();
        $agent = Assistant::for($user);
        $conversationId = $agent->currentConversation();

        abort_if($conversationId === null, 404);
        abort_unless($store->conversationBelongsTo($conversationId, $user->getMorphClass(), $user->getKey()), 403);

        $pending = collect($store->pendingApprovalsFor($conversationId))->firstWhere('id', $toolCallId);
        abort_if($pending === null, 404);

        $decision = $data['decision'] === 'approve'
            ? Decision::approve()
            : Decision::reject('Владелец отклонил это действие.');

        $agent->continue($conversationId, $user)->prompt(Decisions::from([$toolCallId => $decision]));

        return redirect()->route('chat')->with('status', $data['decision'] === 'approve' ? 'Сделано.' : 'Отменено.');
    }
}
