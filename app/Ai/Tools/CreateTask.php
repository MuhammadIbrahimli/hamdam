<?php

namespace App\Ai\Tools;

use App\Enums\TaskState;
use App\Models\User;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;
use Stringable;

class CreateTask implements Tool
{
    public function __construct(protected User $user) {}

    public function description(): Stringable|string
    {
        return 'Создаёт задачу на странице задач владельца. Используй, когда владелец просит сделать что-то, что займёт больше одного ответа.';
    }

    public function handle(Request $request): Stringable|string
    {
        $data = $request->validate([
            'title' => ['required', 'string', 'max:140'],
            'summary' => ['nullable', 'string', 'max:500'],
            'steps' => ['nullable', 'string', 'max:2000'],
        ]);

        $task = $this->user->tasks()->create([
            'title' => $data['title'],
            'summary' => $data['summary'] ?? null,
            'state' => TaskState::Working,
            'steps' => self::parseSteps($data['steps'] ?? ''),
        ]);

        return "Задача #{$task->id} создана.";
    }

    public function schema(JsonSchema $schema): array
    {
        return [
            'title' => $schema->string()->description('Короткое название задачи словами владельца.')->required(),
            'summary' => $schema->string()->description('Одно-два предложения: зачем задача и что нужно к какому сроку.'),
            'steps' => $schema->string()->description('Шаги плана, по одному на строку.'),
        ];
    }

    /**
     * @return list<array{text: string, done: bool}>
     */
    public static function parseSteps(string $steps): array
    {
        return collect(preg_split('/\R/', $steps))
            ->map(fn (string $line) => trim(ltrim(trim($line), '-*•○✱✓0123456789.) ')))
            ->filter()
            ->take(12)
            ->map(fn (string $text) => ['text' => $text, 'done' => false])
            ->values()
            ->all();
    }
}
