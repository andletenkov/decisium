@bug:152 @url:http://127.0.0.1:4791/hover.html
Feature: A click moves the pointer first

  Scenario: A link that replaces itself on hover
    When I click the "Swap me" link
    Then I should see "clicked"
    And I should not see "not clicked"
