<?php

declare(strict_types=1);

final class Orders
{
    /** Returns twice the order value. */
    public static function double(int $value): int
    {
        return $value * 2;
    }
}
