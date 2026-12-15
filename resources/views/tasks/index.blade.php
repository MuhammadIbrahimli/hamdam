@extends('layouts.app')

@section('content')
<h1>Задачи</h1>
@foreach ($states as $state)
    @php($items = $tasks->get($state->value, collect()))
    <h2>{{ $state->label() }} <span class="muted">{{ $items->count() }}</span></h2>
    @foreach ($items as $task)
        <article class="card">
            <strong>{{ $task->title }}</strong>
            @if ($task->summary)<p>{{ $task->summary }}</p>@endif
            @if ($task->question)<p class="question">{{ $task->question }}</p>@endif
            @if ($task->steps)
                <ul class="steps">
                    @foreach ($task->steps as $step)
                        <li>{{ $step['done'] ? '✓' : '○' }} {{ $step['text'] }}</li>
                    @endforeach
                </ul>
            @endif
            @if ($task->state !== \App\Enums\TaskState::Done)
                <form method="POST" action="{{ route('tasks.update', $task) }}">@csrf @method('PATCH')
                    <input type="hidden" name="state" value="done"><button>Отметить готовой</button>
                </form>
            @endif
        </article>
    @endforeach
@endforeach
@endsection
