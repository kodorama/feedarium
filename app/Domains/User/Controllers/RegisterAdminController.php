<?php

namespace App\Domains\User\Controllers;

use Throwable;
use Illuminate\Http\JsonResponse;
use Illuminate\Routing\Controller;
use Illuminate\Support\Facades\Auth;
use Illuminate\Http\RedirectResponse;
use App\Domains\User\Jobs\CreateAdminUserJob;
use Illuminate\Foundation\Bus\DispatchesJobs;
use Illuminate\Validation\ValidationException;
use App\Domains\User\Requests\RegisterAdminRequest;

final class RegisterAdminController extends Controller
{
    use DispatchesJobs;

    /**
     * @throws Throwable
     */
    public function __invoke(RegisterAdminRequest $request): JsonResponse|RedirectResponse
    {
        try {
            $user = $this->dispatchSync(new CreateAdminUserJob($request));
            Auth::login($user);

            if ($request->expectsJson()) {
                return response()->json(['user' => $user], 201);
            }

            return redirect()->route('dashboard');
        } catch (ValidationException $e) {
            $message = $e->errors()['register'][0] ?? 'Administrator registration is unavailable.';

            if ($request->expectsJson()) {
                return response()->json(['error' => $message], 409);
            }

            return redirect()->back()->withErrors(['register' => $message]);
        }
    }
}
