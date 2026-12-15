@extends('layouts.app')

@section('content')
<section id="messages" class="messages">
    @forelse ($messages as $message)
        <div class="msg {{ $message->role }}">{!! nl2br(e($message->content)) !!}</div>
    @empty
        <p class="muted">Напиши, чем помочь.</p>
    @endforelse
</section>

@foreach ($approvals as $approval)
    <div class="card approval">
        <strong>Жду твою кнопку</strong>
        <p class="muted">{{ $approval->reason ?? 'Действие от твоего имени' }}</p>
        <pre>{{ json_encode($approval->arguments, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) }}</pre>
        <div class="row">
            <form method="POST" action="{{ route('approvals.decide', $approval->id) }}">@csrf
                <input type="hidden" name="decision" value="approve"><button class="primary">Сделать</button>
            </form>
            <form method="POST" action="{{ route('approvals.decide', $approval->id) }}">@csrf
                <input type="hidden" name="decision" value="reject"><button>Отменить</button>
            </form>
        </div>
    </div>
@endforeach

<form id="composer" class="composer">
    <textarea name="message" rows="2" placeholder="Сообщение" required @disabled(count($approvals) > 0)></textarea>
    <button class="primary" @disabled(count($approvals) > 0)>Отправить</button>
</form>
@if (count($approvals) > 0)
    <p class="muted">Сначала ответь на действие выше.</p>
@endif
@endsection

@push('scripts')
<script>
const form = document.getElementById('composer');
const list = document.getElementById('messages');
const token = document.querySelector('meta[name=csrf-token]').content;

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = form.message.value.trim();
    if (!text) return;

    const mine = document.createElement('div');
    mine.className = 'msg user';
    mine.textContent = text;
    list.append(mine);

    const reply = document.createElement('div');
    reply.className = 'msg assistant';
    reply.textContent = '…';
    list.append(reply);
    form.message.value = '';
    window.scrollTo(0, document.body.scrollHeight);

    const response = await fetch('{{ route('chat.send') }}', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'Accept': 'text/event-stream', 'X-CSRF-TOKEN': token},
        body: JSON.stringify({message: text}),
    });

    if (!response.ok) {
        reply.textContent = 'Не получилось отправить, попробуй ещё раз.';
        return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', started = false, needsReload = false;

    while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        const parts = buffer.split('\n\n');
        buffer = parts.pop();

        for (const part of parts) {
            const data = part.replace(/^data: /, '');
            if (data === '[DONE]') continue;
            let event;
            try { event = JSON.parse(data); } catch { continue; }
            if (event.type === 'text_delta') {
                if (!started) { reply.textContent = ''; started = true; }
                reply.textContent += event.delta;
                window.scrollTo(0, document.body.scrollHeight);
            }
            if (event.type === 'tool_result' || event.type === 'tool_approval_request') needsReload = true;
        }
    }

    if (needsReload || !started) location.reload();
});
</script>
@endpush
