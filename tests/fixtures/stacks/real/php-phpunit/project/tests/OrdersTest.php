<?php

declare(strict_types=1);

use PHPUnit\Framework\TestCase;

require_once __DIR__ . '/../src/Orders.php';

final class OrdersTest extends TestCase
{
    public function testDoubleZero(): void
    {
        $this->assertSame(0, Orders::double(0));
    }
}
