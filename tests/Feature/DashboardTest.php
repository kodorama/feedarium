<?php

declare(strict_types=1);

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;

uses(RefreshDatabase::class);

test('guests visiting / are redirected to the login page', function () {
    User::factory()->create(); // ensure at least one user exists so no register-admin redirect

    $this->get('/')->assertRedirect('/login');
});

test('authenticated users visiting / are redirected to feeds', function () {
    $user = User::factory()->create();
    $this->actingAs($user);

    $this->get('/')->assertRedirect(route('feeds.index'));
});

test('authenticated users visiting /feeds receive the correct Inertia component and sidebar props', function () {
    $user = User::factory()->create();
    $this->actingAs($user);

    $this->withoutVite()
        ->get('/feeds')
        ->assertStatus(200)
        ->assertInertia(fn ($page) => $page
            ->component('feeds/Index')
            ->has('sidebarCategories')
            ->has('sidebarFeeds')
        );
});

test('shared timezone uses the user preference and falls back to application timezone', function () {
    $user = User::factory()->create(['timezone' => 'Europe/Istanbul']);
    $this->actingAs($user)->withoutVite()->get('/feeds')->assertInertia(fn ($page) => $page->where('timezone', 'Europe/Istanbul'));

    $user->update(['timezone' => null]);
    config(['app.timezone' => 'Europe/London']);
    $this->actingAs($user)->withoutVite()->get('/feeds')->assertInertia(fn ($page) => $page->where('timezone', 'Europe/London'));
});

test('authenticated users visiting /saved receive the correct Inertia component and sidebar props', function () {
    $user = User::factory()->create();
    $this->actingAs($user);

    $this->withoutVite()
        ->get('/saved')
        ->assertStatus(200)
        ->assertInertia(fn ($page) => $page
            ->component('feeds/Saved')
            ->has('sidebarCategories')
            ->has('sidebarFeeds')
        );
});
