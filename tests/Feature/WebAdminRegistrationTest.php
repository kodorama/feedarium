<?php

use App\Models\User;

describe('Admin Registration (Web)', function () {
    it('registers the first admin user via the web route', function () {
        $response = $this->post('/register-admin', [
            'name' => 'Admin User',
            'email' => 'admin@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ]);

        $response->assertRedirect(route('dashboard'));
        $this->assertDatabaseHas('users', [
            'email' => 'admin@example.com',
            'is_admin' => true,
        ]);
        $this->assertAuthenticated();
    });

    it('rejects a stale setup page after a concurrent setup request wins', function () {
        $this->get('/register-admin')->assertOk();
        $this->get('/register-admin')->assertOk();

        $first = $this->post('/register-admin', [
            'name' => 'First Admin',
            'email' => 'first@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ]);
        $first->assertRedirect(route('dashboard'));

        auth()->logout();

        $this->from('/register-admin')->post('/register-admin', [
            'name' => 'Second Admin',
            'email' => 'second@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertRedirect('/register-admin')->assertSessionHasErrors('register');

        $this->assertDatabaseCount('users', 1);
    });

    it('hides the administrator setup page after installation', function () {
        User::factory()->create(['is_admin' => true]);

        $this->get('/register-admin')->assertNotFound();
    });

    it('shares the initial-installation guard between web and API registration', function () {
        $this->post('/register-admin', [
            'name' => 'First Admin',
            'email' => 'first@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertRedirect(route('dashboard'));

        auth()->logout();

        $this->postJson('/api/register-admin', [
            'name' => 'Second Admin',
            'email' => 'second@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertConflict();

        $this->assertDatabaseCount('users', 1);
    });
});
