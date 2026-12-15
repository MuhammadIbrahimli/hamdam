<!DOCTYPE html>
<html lang="ru">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="csrf-token" content="{{ csrf_token() }}">
    <meta name="theme-color" content="#1f2937">
    <link rel="manifest" href="/manifest.webmanifest">
    <title>{{ $title ?? config('hamdam.name') }}</title>
    <link rel="stylesheet" href="/app.css">
</head>
<body>
@auth
    <nav class="nav">
        <a href="{{ route('chat') }}" @class(['active' => request()->routeIs('chat')])>Чат</a>
        <a href="{{ route('tasks') }}" @class(['active' => request()->routeIs('tasks')])>Задачи</a>
        <a href="{{ route('memory') }}" @class(['active' => request()->routeIs('memory')])>Память</a>
        <form method="POST" action="{{ route('logout') }}" class="logout">@csrf<button>Выйти</button></form>
    </nav>
@endauth
<main class="main">
    @if (session('status'))
        <p class="flash">{{ session('status') }}</p>
    @endif
    @yield('content')
</main>
@stack('scripts')
</body>
</html>
