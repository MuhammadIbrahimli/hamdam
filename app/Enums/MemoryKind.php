<?php

namespace App\Enums;

enum MemoryKind: string
{
    /** The owner said it in their own words. Only these can become rules. */
    case Stated = 'stated';

    /** The assistant worked it out. It may prompt a question, never a rule. */
    case Inferred = 'inferred';

    public function label(): string
    {
        return match ($this) {
            self::Stated => 'сказал ты',
            self::Inferred => 'догадка',
        };
    }
}
