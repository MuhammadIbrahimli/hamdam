<?php

namespace App\Ai\Tools;

use App\Enums\TaskState;
use App\Models\User;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Illuminate\Validation\Rule;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;
use Stringable;

class UpdateTask implements Tool
{
    public function __construct(protected User $user) {}

    public function description(): Stringable|string
    {
        return 'Меняет состояние задачи владельца, вопрос к нему или отмечает выполненный шаг. Состояние done ставь, только когда владелец сам сказал, что задача закрыта.';
    }

    public function handle(Request $request): Stringable|string
    {
        $data = $request->validate([
            'task_id' => ['required', 'integer'],
            'state' => ['nullable', Rule::enum(TaskState::class)],
            'question' => ['nullable', 'string', 'max:200'],
            'finished_step' => ['nullable', 'integer', 'min:1'],
        ]);

        $task = $this->user->tasks()->find($data['task_id']);

        if ($task === null) {
            return 'Такой задачи нет.';
        }

        if (isset($data['state'])) {
            $task->state = TaskState::from($data['state']);
        }

        if (array_key_exists('question', $data)) {
            $task->question = $data['question'];
        }

        if (isset($data['finished_step'])) {
            $steps = $task->steps ?? [];
            $index = $data['finished_step'] - 1;

            if (isset($steps[$index])) {
                $steps[$index]['done'] = true;
                $task->steps = $steps;
            }
        }

        $task->save();

        return "Задача #{$task->id}: {$task->state->label()}.";
    }

    public function schema(JsonSchema $schema): array
    {
        return [
            'task_id' => $schema->integer()->required(),
            'state' => $schema->string()->enum(array_column(TaskState::cases(), 'value')),
            'question' => $schema->string()->description('Вопрос к владельцу, если задача ждёт его ответа.'),
            'finished_step' => $schema->integer()->description('Номер выполненного шага, начиная с 1.'),
        ];
    }
}
