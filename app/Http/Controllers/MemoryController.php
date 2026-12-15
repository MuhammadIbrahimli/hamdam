<?php

namespace App\Http\Controllers;

use App\Models\Memory;
use App\Support\ActionPolicy;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class MemoryController extends Controller
{
    public function index(Request $request)
    {
        return view('memory.index', [
            'memories' => $request->user()->memories()->latest()->get(),
            'relaxable' => ActionPolicy::relaxableKinds(),
            'autoApprove' => $request->user()->auto_approve ?? [],
            'alwaysAsk' => array_intersect_key(config('hamdam.actions'), array_flip(config('hamdam.always_ask'))),
        ]);
    }

    public function destroy(Request $request, Memory $memory)
    {
        abort_unless($memory->user_id === $request->user()->id, 404);
        $memory->delete();

        return back()->with('status', 'Забыл.');
    }

    public function updateApprovals(Request $request)
    {
        $data = $request->validate([
            'auto_approve' => ['array'],
            'auto_approve.*' => [Rule::in(array_keys(ActionPolicy::relaxableKinds()))],
        ]);

        $request->user()->update(['auto_approve' => array_values($data['auto_approve'] ?? [])]);

        return back()->with('status', 'Сохранено.');
    }
}
