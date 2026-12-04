using Xunit;

namespace Orders.Tests;

public class TotalTests
{
    [Fact]
    public void DoubleZero() => Assert.Equal(0, Total.Double(0));
}
