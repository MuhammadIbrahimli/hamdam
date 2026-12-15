@extends('layouts.app')

@section('content')
<form method="POST" action="/login" class="card narrow">
    @csrf
    <h1>{{ config('hamdam.name') }}</h1>
    <label>Почта <input type="email" name="email" value="{{ old('email') }}" required autofocus></label>
    <label>Пароль <input type="password" name="password" required></label>
    @error('email')<p class="error">{{ $message }}</p>@enderror
    <button class="primary">Войти</button>
</form>
@endsection
