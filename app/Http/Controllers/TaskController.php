<?php

namespace App\Http\Controllers;

use App\Enums\TaskState;
use App\Models\Task;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class TaskController extends Controller
{
    public function index(Request $request)
    {
        $tasks = $request->user()->tasks()->latest('updated_at')->get()->groupBy(fn (Task $task) => $task->state->value);

        return view('tasks.index', ['tasks' => $tasks, 'states' => TaskState::cases()]);
    }

    public function update(Request $request, Task $task)
    {
        abort_unless($task->user_id === $request->user()->id, 404);

        $data = $request->validate(['state' => ['required', Rule::enum(TaskState::class)]]);
        $task->update($data);

        return back();
    }
}
