<?php

use App\Http\Controllers\ApprovalController;
use App\Http\Controllers\Auth\LoginController;
use App\Http\Controllers\ChatController;
use App\Http\Controllers\MemoryController;
use App\Http\Controllers\TaskController;
use Illuminate\Support\Facades\Route;

Route::middleware('guest')->group(function () {
    Route::get('/login', [LoginController::class, 'show'])->name('login');
    Route::post('/login', [LoginController::class, 'login']);
});

Route::middleware('auth')->group(function () {
    Route::post('/logout', [LoginController::class, 'logout'])->name('logout');

    Route::get('/', [ChatController::class, 'index'])->name('chat');
    Route::post('/chat', [ChatController::class, 'send'])->middleware('throttle:30,1')->name('chat.send');
    Route::post('/approvals/{toolCallId}', [ApprovalController::class, 'decide'])->name('approvals.decide');

    Route::get('/tasks', [TaskController::class, 'index'])->name('tasks');
    Route::patch('/tasks/{task}', [TaskController::class, 'update'])->name('tasks.update');

    Route::get('/memory', [MemoryController::class, 'index'])->name('memory');
    Route::delete('/memory/{memory}', [MemoryController::class, 'destroy'])->name('memory.destroy');
    Route::put('/settings/approvals', [MemoryController::class, 'updateApprovals'])->name('settings.approvals');
});
