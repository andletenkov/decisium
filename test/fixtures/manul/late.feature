@bug:154 @url:http://127.0.0.1:4791/late.html
Feature: An action waits for a target that has not arrived yet

  Scenario: Products and a form that arrive late
    When I click "Add to cart"
    Then I should see "Cart: 1"
    When I enter "01001" as the zip code
    And I click "Pay"
    Then I should see "Paid, shipping to 01001"
    And the price should be "$24.50"
