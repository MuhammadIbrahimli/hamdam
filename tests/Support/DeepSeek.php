<?php

namespace Tests\Support;

/**
 * Builds DeepSeek chat-completion responses for Http::fake().
 */
class DeepSeek
{
    public static function text(string $text): array
    {
        return self::completion(['role' => 'assistant', 'content' => $text], 'stop');
    }

    public static function toolCall(string $tool, array $arguments, string $id = 'call_1'): array
    {
        return self::completion([
            'role' => 'assistant',
            'content' => null,
            'tool_calls' => [[
                'id' => $id,
                'type' => 'function',
                'function' => ['name' => $tool, 'arguments' => json_encode($arguments)],
            ]],
        ], 'tool_calls');
    }

    protected static function completion(array $message, string $finishReason): array
    {
        return [
            'id' => 'cmpl-'.uniqid(),
            'object' => 'chat.completion',
            'created' => time(),
            'model' => 'deepseek-flash',
            'choices' => [['index' => 0, 'message' => $message, 'finish_reason' => $finishReason]],
            'usage' => ['prompt_tokens' => 10, 'completion_tokens' => 5, 'total_tokens' => 15],
        ];
    }
}
