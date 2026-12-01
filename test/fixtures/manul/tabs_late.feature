@url:http://127.0.0.1:4791/tabs.html
Feature: A tab opened a moment after the click is followed

  Scenario: A check waits for it
    When I click "Open the product later"
    Then I should see "Manul Plush"

  Scenario: So does an action
    When I click "Open the product later"
    And I click "Add to cart"
    Then I should see "In cart: 1"
