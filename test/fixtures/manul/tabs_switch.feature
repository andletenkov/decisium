@bug:157 @url:http://127.0.0.1:4791/tabs.html
Feature: Going back and forth between open tabs

  Scenario: Open a second tab, then go back
    When I click the "Open the product" link
    And I click "Add to cart"
    And I switch to the first tab
    Then I should see "Shop front"
    And I should not see "In cart: 1"
    When I switch to the Product tab
    Then I should see "In cart: 1"
    When I switch to the tab at tabs.html
    Then I should see "Shop front"
