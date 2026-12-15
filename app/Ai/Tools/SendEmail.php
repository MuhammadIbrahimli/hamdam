<?php

namespace App\Ai\Tools;

use App\Models\User;
use App\Support\ActionPolicy;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Illuminate\Support\Facades\Mail;
use Laravel\Ai\Approvals\Approval;
use Laravel\Ai\Concerns\InteractsWithApprovals;
use Laravel\Ai\Contracts\Approvable;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;
use Stringable;

/**
 * Sends an email in the owner's name. Waits for the owner's button unless
 * the owner switched "send_message" to "no need to ask".
 */
class SendEmail implements Approvable, Tool
{
    use InteractsWithApprovals;

    public function __construct(protected User $user) {}

    public function description(): Stringable|string
    {
        return 'Отправляет письмо от имени владельца. Пиши от первого лица, как владелец. Отправка ждёт кнопки владельца, если он не разрешил иначе.';
    }

    protected function needsApproval(Request $request): Approval|bool
    {
        return ActionPolicy::requiresApproval($this->user, 'send_message')
            ? Approval::required('Письмо уходит от твоего имени')
            : false;
    }

    public function handle(Request $request): Stringable|string
    {
        $data = $request->validate([
            'to' => ['required', 'email'],
            'subject' => ['required', 'string', 'max:200'],
            'body' => ['required', 'string', 'max:10000'],
        ]);

        Mail::raw($data['body'], function ($message) use ($data) {
            $message->to($data['to'])->subject($data['subject']);
        });

        $this->user->outboxMessages()->create([
            ...$data,
            'channel' => 'email',
            'sent_at' => now(),
        ]);

        return "Письмо отправлено на {$data['to']}.";
    }

    public function schema(JsonSchema $schema): array
    {
        return [
            'to' => $schema->string()->format('email')->required(),
            'subject' => $schema->string()->required(),
            'body' => $schema->string()->required(),
        ];
    }
}
