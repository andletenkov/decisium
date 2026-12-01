@url:http://127.0.0.1:4791/tabs.html
Feature: A tab a Step opens is followed

  Scenario: A link with target=_blank
    When I click the "Open the product" link
    Then I should see "Manul Plush"
    When I click "Add to cart"
    Then I should see "In cart: 1"
