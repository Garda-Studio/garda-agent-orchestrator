require_relative "../lib/orders"

RSpec.describe Orders do
  it "double_zero" do
    expect(Orders.double(0)).to eq(0)
  end

  it "double_task" do
    expect(Orders.double(2)).to eq(4)
  end
end
