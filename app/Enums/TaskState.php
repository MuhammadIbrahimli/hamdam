<?php

namespace App\Enums;

enum TaskState: string
{
    case Working = 'working';
    case NeedsYou = 'needs_you';
    case Stopped = 'stopped';
    case Done = 'done';

    public function label(): string
    {
        return match ($this) {
            self::Working => 'В работе',
            self::NeedsYou => 'Нужен ты',
            self::Stopped => 'Остановлено',
            self::Done => 'Готово',
        };
    }
}
