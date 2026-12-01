@url:http://127.0.0.1:4791/extract.html
Feature: A value is read, not its caption

  Scenario: Captions in their many forms
    Then the price should be "$24.50"
    And the total should be "42 items"
    And the shipping should be "Free"
    And the order should be "1234"
    And the status should be "Shipped"
    And the weight should be "2 kg"

  Scenario: Text that is not a caption is read whole
    Then the product name should be "Manul Plush"
    And the gift option should be "Gift wrap"

  Scenario: By id or test id
    Then the order total should be "$61.20"
    And the ETA should be "Tuesday"
    And the summary line should be "Subtotal: $55.00"
