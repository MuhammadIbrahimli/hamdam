<?php

namespace App\Support;

use App\Models\User;
use InvalidArgumentException;

/**
 * Decides in code, not in the model, whether an outward action waits for
 * the owner's button. The model can never change this decision.
 */
class ActionPolicy
{
    public static function requiresApproval(User $user, string $kind): bool
    {
        if (! array_key_exists($kind, config('hamdam.actions'))) {
            throw new InvalidArgumentException("Unknown action kind [{$kind}].");
        }

        if (in_array($kind, config('hamdam.always_ask'), true)) {
            return true;
        }

        return ! in_array($kind, $user->auto_approve ?? [], true);
    }

    /**
     * Kinds the owner may switch to "no need to ask".
     *
     * @return array<string, string>
     */
    public static function relaxableKinds(): array
    {
        return array_diff_key(config('hamdam.actions'), array_flip(config('hamdam.always_ask')));
    }
}
