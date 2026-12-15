# Hamdam: notes for coding agents

- Laravel 13, PHP 8.3, laravel/ai with DeepSeek as the default provider. No frontend build: Blade views and `public/app.css`.
- Run `php artisan test` and `./vendor/bin/pint --test` before every commit. Tests fake DeepSeek with `Http::fake()` (see `tests/Support/DeepSeek.php`) and never call the real API.
- Every table that holds the owner's data has `user_id`; always query through the user (`$user->tasks()`), never globally.
- Whether an outward action waits for the owner's button is decided in `App\Support\ActionPolicy`, never by the model. New outward tools implement `Laravel\Ai\Contracts\Approvable` and call the policy.
- Never put passwords, sign-in codes or card numbers into a prompt, a tool result or a log.
