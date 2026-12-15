<?php

namespace App\Models;

use App\Enums\MemoryKind;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Memory extends Model
{
    protected $fillable = ['kind', 'body'];

    protected function casts(): array
    {
        return ['kind' => MemoryKind::class];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
