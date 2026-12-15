<?php

namespace App\Console\Commands;

use App\Models\User;
use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Validator;

#[Signature('hamdam:user {email} {name}')]
#[Description('Create or update the owner account (asks for the password)')]
class CreateOwner extends Command
{
    public function handle(): int
    {
        $password = $this->secret('Пароль (минимум 12 символов)');

        $validator = Validator::make(
            ['email' => $this->argument('email'), 'password' => $password],
            ['email' => ['required', 'email'], 'password' => ['required', 'string', 'min:12']],
        );

        if ($validator->fails()) {
            $this->error($validator->errors()->first());

            return self::FAILURE;
        }

        User::updateOrCreate(
            ['email' => $this->argument('email')],
            ['name' => $this->argument('name'), 'password' => $password],
        );

        $this->info('Готово. Теперь можно войти.');

        return self::SUCCESS;
    }
}
