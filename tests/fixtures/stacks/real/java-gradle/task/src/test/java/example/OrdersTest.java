package example;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class OrdersTest {
    @Test
    void doubleZero() {
        assertEquals(0, Orders.doubled(0));
    }

    @Test
    void doubleTask() {
        assertEquals(4, Orders.doubled(2));
    }
}
