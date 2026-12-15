<?php

return [

    /*
    | The assistant's display name. Change it here and in APP_NAME.
    */
    'name' => env('HAMDAM_NAME', 'Hamdam'),

    /*
    | The owner's time zone. All schedules and times in replies use it.
    */
    'timezone' => env('HAMDAM_TIMEZONE', 'Asia/Baku'),

    /*
    | Quiet hours: no check-ins are sent between these hours (owner's time).
    */
    'quiet_hours' => [
        'start' => (int) env('HAMDAM_QUIET_START', 22),
        'end' => (int) env('HAMDAM_QUIET_END', 9),
    ],

    /*
    | Morning brief time and check-in times, in the owner's time zone.
    */
    'morning_brief_at' => env('HAMDAM_MORNING_BRIEF_AT', '09:00'),
    'check_ins_at' => array_filter(explode(',', env('HAMDAM_CHECK_INS_AT', '13:00,18:00'))),

    /*
    | Kinds of outward actions. Each one waits for the owner's button unless
    | the owner switched it to "no need to ask" in settings. The kinds listed
    | under "always_ask" can never be switched off, whatever the settings say.
    */
    'actions' => [
        'send_message' => 'Отправить сообщение или письмо',
        'public_post' => 'Опубликовать пост или статью',
        'payment' => 'Оплатить или перевести деньги',
        'account_security' => 'Сменить пароль, почту или 2FA',
        'delete' => 'Удалить данные',
    ],

    'always_ask' => ['payment', 'account_security'],

    /*
    | Which model to use for what. The "smart" model is used for long tasks.
    */
    'models' => [
        'chat' => env('DEEPSEEK_MODEL', 'deepseek-flash'),
        'smart' => env('DEEPSEEK_SMART_MODEL', 'deepseek-v4-pro'),
    ],

    /*
    | How many memory lines go into every prompt.
    */
    'memory_limit' => (int) env('HAMDAM_MEMORY_LIMIT', 60),

];
