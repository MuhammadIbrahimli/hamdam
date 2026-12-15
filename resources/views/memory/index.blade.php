@extends('layouts.app')

@section('content')
<h1>Что я о тебе помню</h1>
@forelse ($memories as $memory)
    <div class="card row between">
        <span>{{ $memory->body }} <span class="muted">({{ $memory->kind->label() }})</span></span>
        <form method="POST" action="{{ route('memory.destroy', $memory) }}">@csrf @method('DELETE')<button>Забыть</button></form>
    </div>
@empty
    <p class="muted">Пока ничего.</p>
@endforelse

<h2>Что делать без вопроса</h2>
<form method="POST" action="{{ route('settings.approvals') }}" class="card">
    @csrf @method('PUT')
    @foreach ($relaxable as $kind => $label)
        <label class="check"><input type="checkbox" name="auto_approve[]" value="{{ $kind }}" @checked(in_array($kind, $autoApprove))> {{ $label }}</label>
    @endforeach
    <p class="muted">Всегда с вопросом: {{ implode(', ', $alwaysAsk) }}.</p>
    <button class="primary">Сохранить</button>
</form>
@endsection
