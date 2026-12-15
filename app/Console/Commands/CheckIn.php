<?php

namespace App\Console\Commands;

use App\Ai\Agents\Assistant;
use App\Models\User;
use App\Support\QuietHours;
use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;
use Throwable;

#[Signature('hamdam:check-in {--brief : Write the morning brief instead of a check-in}')]
#[Description('Run a check-in (or the morning brief) for every owner, outside quiet hours')]
class CheckIn extends Command
{
    /** Hidden in the chat: marks a prompt that came from the scheduler, not the owner. */
    public const PREFIX = '[Плановая проверка]';

    /** The assistant answers this when there is nothing worth the owner's attention. */
    public const NOTHING = 'NOTHING';

    public function handle(): int
    {
        if (! $this->option('brief') && QuietHours::active()) {
            $this->info('Тихие часы, проверку пропускаю.');

            return self::SUCCESS;
        }

        $prompt = $this->option('brief')
            ? self::PREFIX.' Утренний брифинг: напиши, что сегодня важнее всего по открытым задачам и что ждёт ответа владельца. Коротко, до 6 строк.'
            : self::PREFIX.' Посмотри открытые задачи. Если есть то, что владельцу важно узнать сейчас, напиши коротко. Если нет, ответь ровно '.self::NOTHING.'.';

        User::query()->each(function (User $user) use ($prompt) {
            try {
                Assistant::for($user)->prompt($prompt);
            } catch (Throwable $e) {
                report($e);
                $this->error("Проверка для {$user->email} не прошла: {$e->getMessage()}");
            }
        });

        return self::SUCCESS;
    }
}
