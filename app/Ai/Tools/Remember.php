<?php

namespace App\Ai\Tools;

use App\Enums\MemoryKind;
use App\Models\User;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Illuminate\Validation\Rule;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;
use Stringable;

class Remember implements Tool
{
    public function __construct(protected User $user) {}

    public function description(): Stringable|string
    {
        return 'Сохраняет в долгую память факт о владельце или его делах. kind=stated только для того, что владелец сказал сам; всё, что ты вывел, это inferred. Не сохраняй пароли, коды, номера карт и документов, здоровье и деньги без прямой просьбы.';
    }

    public function handle(Request $request): Stringable|string
    {
        $data = $request->validate([
            'body' => ['required', 'string', 'max:300'],
            'kind' => ['required', Rule::enum(MemoryKind::class)],
        ]);

        $this->user->memories()->create($data);

        return 'Запомнил.';
    }

    public function schema(JsonSchema $schema): array
    {
        return [
            'body' => $schema->string()->description('Одна короткая строка.')->required(),
            'kind' => $schema->string()->enum(['stated', 'inferred'])->required(),
        ];
    }
}
